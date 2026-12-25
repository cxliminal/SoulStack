import AppKit
import Carbon.HIToolbox
import Darwin
import Foundation

// MARK: - Single Instance Lock

private final class InstanceLock {
    private var fd: Int32 = -1

    func acquire() -> Bool {
        let envHome = ProcessInfo.processInfo.environment["SOUL_HOME"]
        let baseDir = envHome?.isEmpty == false
            ? envHome!
            : (NSHomeDirectory() + "/.local/share/soulstack")
        try? FileManager.default.createDirectory(atPath: baseDir, withIntermediateDirectories: true)
        let path = baseDir + "/menubar.lock"
        fd = open(path, O_CREAT | O_RDWR, 0o600)
        guard fd >= 0 else { return false }
        if flock(fd, LOCK_EX | LOCK_NB) != 0 {
            close(fd)
            fd = -1
            return false
        }
        return true
    }

    deinit {
        if fd >= 0 {
            flock(fd, LOCK_UN)
            close(fd)
        }
    }
}

private extension LocalClient {
    func openPage(_ hash: String = "today") {
        let clean = hash.hasPrefix("#") ? String(hash.dropFirst()) : hash
        guard let url = localURL("/#\(clean)") else { return }
        Task { @MainActor in DesktopLinks.open(url) }
    }
}

// MARK: - Global Hotkey Manager (Carbon RegisterEventHotKey, no Accessibility permission required)

private enum HotkeyPreset: String, CaseIterable {
    case optionShiftSpace = "option_shift_space"
    case optionSpace = "option_space"
    case controlOptionSpace = "control_option_space"
    case disabled = "disabled"

    var title: String {
        switch self {
        case .optionShiftSpace: return "⌥⇧ Space（推荐）"
        case .optionSpace: return "⌥ Space"
        case .controlOptionSpace: return "⌃⌥ Space"
        case .disabled: return "关闭全局快捷键"
        }
    }

    var carbonModifiers: UInt32 {
        switch self {
        case .optionShiftSpace: return UInt32(optionKey | shiftKey)
        case .optionSpace: return UInt32(optionKey)
        case .controlOptionSpace: return UInt32(controlKey | optionKey)
        case .disabled: return 0
        }
    }
}

private var sharedHotkeyCallback: (() -> Void)?

private final class GlobalHotkeyManager {
    private var hotKeyRef: EventHotKeyRef?
    private var handlerRef: EventHandlerRef?
    private(set) var preset: HotkeyPreset = .optionShiftSpace
    private(set) var conflictMessage: String?

    init(onTrigger: @escaping () -> Void) {
        sharedHotkeyCallback = onTrigger
        var eventType = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
        InstallEventHandler(
            GetApplicationEventTarget(),
            { _, _, _ -> OSStatus in
                DispatchQueue.main.async { sharedHotkeyCallback?() }
                return noErr
            },
            1,
            &eventType,
            nil,
            &handlerRef
        )
        let saved = UserDefaults.standard.string(forKey: "SoulStackHotkeyPreset")
        let initial = saved.flatMap(HotkeyPreset.init(rawValue:)) ?? .optionShiftSpace
        register(initial)
    }

    func register(_ newPreset: HotkeyPreset) {
        if let ref = hotKeyRef {
            UnregisterEventHotKey(ref)
            hotKeyRef = nil
        }
        preset = newPreset
        conflictMessage = nil
        UserDefaults.standard.set(newPreset.rawValue, forKey: "SoulStackHotkeyPreset")
        guard newPreset != .disabled else { return }
        let hotKeyID = EventHotKeyID(signature: 0x53534252, id: 1) // 'SSBR'
        let status = RegisterEventHotKey(
            UInt32(kVK_Space),
            newPreset.carbonModifiers,
            hotKeyID,
            GetApplicationEventTarget(),
            0,
            &hotKeyRef
        )
        if status != noErr {
            conflictMessage = "快捷键 \(newPreset.title) 已被其他应用占用，请在菜单切换。"
        }
    }
}

// MARK: - Spotlight-style Quick Capture Floating Panel

private final class QuickPanel: NSPanel {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { true }
}

private final class QuickCaptureController: NSObject, NSTextFieldDelegate, NSWindowDelegate {
    private let client: LocalClient
    private let onRefresh: () -> Void
    private let panel: QuickPanel
    private let modeControl = NSSegmentedControl(labels: ["极速记待办", "发给 AI 助理", "私密速记"], trackingMode: .selectOne, target: nil, action: nil)
    private let inputField = NSTextField()
    private let planControl = NSSegmentedControl(labels: ["今天", "明天", "无日期"], trackingMode: .selectOne, target: nil, action: nil)
    private let continueNote = NSButton(checkboxWithTitle: "续写上一条", target: nil, action: nil)
    private let pasteButton = NSButton(title: "粘贴剪贴板", target: nil, action: nil)
    private let submitButton = NSButton(title: "保存", target: nil, action: nil)
    private let statusLabel = NSTextField(labelWithString: "")
    private let approvalButton = NSButton(title: "", target: nil, action: nil)
    private let tasksStack = NSStackView()
    private var previousApp: NSRunningApplication?
    private var latestSummary: QuickSummary?
    private var draftRevision = 0
    private var pendingNote: (text: String, requestId: UUID)?
    private var savedNoteID: UUID? = UserDefaults.standard.string(forKey: "SoulStackLastQuickNote").flatMap(UUID.init(uuidString:))
    private var pendingTask: (title: String, planDate: String?, requestId: UUID)?
    private var completing = Set<String>()
    private var startingFocus = false
    private var cue: NSSound?
    var feedbackEnabled: Bool {
        get { UserDefaults.standard.bool(forKey: "SoulStackQuickSounds") }
        set {
            UserDefaults.standard.set(newValue, forKey: "SoulStackQuickSounds")
            if !newValue { cue?.stop() }
        }
    }

    // Only a successful request in the active floating panel gets feedback.
    // Periodic refreshes and writes completed after dismissal stay silent.
    private func playFeedback(_ name: String) {
        guard feedbackEnabled, panel.isKeyWindow,
              let file = Bundle.main.url(forResource: name, withExtension: "wav"),
              let sound = NSSound(contentsOf: file, byReference: false) else { return }
        cue?.stop()
        cue = sound
        sound.volume = 0.55
        sound.play()
    }

    private var draft: QuickDraft {
        QuickDraft(text: inputField.stringValue, mode: modeControl.selectedSegment,
                   plan: planControl.selectedSegment, revision: draftRevision)
    }

    func controlTextDidChange(_ notification: Notification) {
        draftRevision += 1
    }

    private var busy = false

    init(client: LocalClient, onRefresh: @escaping () -> Void) {
        self.client = client
        self.onRefresh = onRefresh
        self.panel = QuickPanel(
            contentRect: NSRect(x: 0, y: 0, width: 520, height: 390),
            styleMask: [.titled, .closable, .fullSizeContentView, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        super.init()
        configurePanel()
    }

    private func configurePanel() {
        panel.titleVisibility = .hidden
        panel.titlebarAppearsTransparent = true
        panel.isFloatingPanel = true
        panel.level = .floating
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .transient]
        panel.isMovableByWindowBackground = true
        panel.delegate = self

        let content = NSVisualEffectView(frame: panel.contentRect(forFrameRect: panel.frame))
        content.material = .popover
        content.blendingMode = .behindWindow
        content.state = .active
        panel.contentView = content

        let root = NSStackView()
        root.orientation = .vertical
        root.alignment = .leading
        root.spacing = 12
        root.edgeInsets = NSEdgeInsets(top: 18, left: 18, bottom: 16, right: 18)
        root.translatesAutoresizingMaskIntoConstraints = false
        content.addSubview(root)
        NSLayoutConstraint.activate([
            root.leadingAnchor.constraint(equalTo: content.leadingAnchor),
            root.trailingAnchor.constraint(equalTo: content.trailingAnchor),
            root.topAnchor.constraint(equalTo: content.topAnchor),
            root.bottomAnchor.constraint(equalTo: content.bottomAnchor),
        ])

        // Header row
        let header = NSStackView()
        header.orientation = .horizontal
        header.alignment = .centerY
        header.distribution = .fill
        let titleLbl = NSTextField(labelWithString: "Soul Stack 快捷录入")
        titleLbl.font = NSFont.systemFont(ofSize: 14, weight: .semibold)
        modeControl.selectedSegment = 0
        modeControl.target = self
        modeControl.action = #selector(modeChanged)
        header.addArrangedSubview(titleLbl)
        let spacer = NSView()
        spacer.setContentHuggingPriority(.defaultLow, for: .horizontal)
        header.addArrangedSubview(spacer)
        header.addArrangedSubview(modeControl)
        header.translatesAutoresizingMaskIntoConstraints = false
        root.addArrangedSubview(header)
        header.widthAnchor.constraint(equalTo: root.widthAnchor, constant: -36).isActive = true

        // Input field
        inputField.placeholderString = "输入待办标题，回车即保存（Esc 关闭）"
        inputField.font = NSFont.systemFont(ofSize: 15)
        inputField.bezelStyle = .roundedBezel
        inputField.delegate = self
        inputField.translatesAutoresizingMaskIntoConstraints = false
        root.addArrangedSubview(inputField)
        inputField.widthAnchor.constraint(equalTo: root.widthAnchor, constant: -36).isActive = true

        // Controls row
        let controls = NSStackView()
        controls.orientation = .horizontal
        controls.alignment = .centerY
        controls.spacing = 8
        planControl.selectedSegment = 0
        pasteButton.bezelStyle = .rounded
        pasteButton.target = self
        pasteButton.action = #selector(pasteClipboard)
        pasteButton.isHidden = true
        submitButton.bezelStyle = .rounded
        submitButton.keyEquivalent = "\r"
        submitButton.target = self
        submitButton.action = #selector(submitAction)
        controls.addArrangedSubview(planControl)
        controls.addArrangedSubview(pasteButton)
        continueNote.isHidden = true
        controls.addArrangedSubview(continueNote)
        let cSpacer = NSView()
        cSpacer.setContentHuggingPriority(.defaultLow, for: .horizontal)
        controls.addArrangedSubview(cSpacer)
        controls.addArrangedSubview(submitButton)
        controls.translatesAutoresizingMaskIntoConstraints = false
        root.addArrangedSubview(controls)
        controls.widthAnchor.constraint(equalTo: root.widthAnchor, constant: -36).isActive = true

        // Status line
        statusLabel.font = NSFont.systemFont(ofSize: 12)
        statusLabel.textColor = .secondaryLabelColor
        statusLabel.lineBreakMode = .byTruncatingTail
        root.addArrangedSubview(statusLabel)

        // Pending approvals banner
        approvalButton.bezelStyle = .rounded
        approvalButton.target = self
        approvalButton.action = #selector(openPending)
        approvalButton.isHidden = true
        root.addArrangedSubview(approvalButton)

        // Divider
        let sep = NSBox()
        sep.boxType = .separator
        sep.translatesAutoresizingMaskIntoConstraints = false
        root.addArrangedSubview(sep)
        sep.widthAnchor.constraint(equalTo: root.widthAnchor, constant: -36).isActive = true

        // Today tasks list
        let listHeader = NSTextField(labelWithString: "今日待办（可直接勾选完成）")
        listHeader.font = NSFont.systemFont(ofSize: 12, weight: .medium)
        listHeader.textColor = .secondaryLabelColor
        root.addArrangedSubview(listHeader)

        tasksStack.orientation = .vertical
        tasksStack.alignment = .leading
        tasksStack.spacing = 6
        tasksStack.translatesAutoresizingMaskIntoConstraints = false
        root.addArrangedSubview(tasksStack)
        tasksStack.widthAnchor.constraint(equalTo: root.widthAnchor, constant: -36).isActive = true

        // Footer quick links
        let foot = NSStackView()
        foot.orientation = .horizontal
        foot.spacing = 8
        let btnHome = makeLinkButton("打开主页", action: #selector(openHome))
        let btnCal = makeLinkButton("统一日历", action: #selector(openCalendar))
        let btnNotes = makeLinkButton("打开笔记", action: #selector(openNotes))
        let btnVoice = makeLinkButton("语音对话", action: #selector(openVoice))
        let btnFocus = makeLinkButton("25分专注…", action: #selector(chooseFocusMode(_:)))
        foot.addArrangedSubview(btnHome)
        foot.addArrangedSubview(btnCal)
        foot.addArrangedSubview(btnNotes)
        foot.addArrangedSubview(btnVoice)
        foot.addArrangedSubview(btnFocus)
        root.addArrangedSubview(foot)
    }

    private func makeLinkButton(_ title: String, action: Selector) -> NSButton {
        let btn = NSButton(title: title, target: self, action: action)
        btn.bezelStyle = .rounded
        btn.controlSize = .small
        return btn
    }

    func toggle() {
        if panel.isVisible {
            hideAndRestoreFocus()
        } else {
            show()
        }
    }

    func show() {
        draftRevision += 1
        previousApp = NSWorkspace.shared.frontmostApplication
        if let screen = NSScreen.main {
            let f = screen.visibleFrame
            let x = f.midX - panel.frame.width / 2
            let y = f.maxY - panel.frame.height - 90
            panel.setFrameOrigin(NSPoint(x: x, y: y))
        }
        panel.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        panel.makeFirstResponder(inputField)
        onRefresh()
    }

    func hideAndRestoreFocus() {
        panel.orderOut(nil)
        if let prev = previousApp, prev.processIdentifier != ProcessInfo.processInfo.processIdentifier {
            prev.activate(options: [])
        }
        previousApp = nil
    }

    func update(summary: QuickSummary?) {
        latestSummary = summary
        for v in tasksStack.arrangedSubviews {
            tasksStack.removeArrangedSubview(v)
            v.removeFromSuperview()
        }
        guard let summary else {
            let offline = NSTextField(labelWithString: "无法连接本机 Soul Stack 服务（\(client.baseURL)）")
            offline.textColor = .systemRed
            offline.font = NSFont.systemFont(ofSize: 12)
            tasksStack.addArrangedSubview(offline)
            approvalButton.isHidden = true
            return
        }
        if summary.pendingApprovals > 0 {
            approvalButton.title = "有 \(summary.pendingApprovals) 项 AI 提案待审批 → 打开审批"
            approvalButton.isHidden = false
        } else {
            approvalButton.isHidden = true
        }
        let top = Array(summary.todayTasks.prefix(5))
        if top.isEmpty {
            let empty = NSTextField(labelWithString: "今日待办已全部清空 🎉")
            empty.textColor = .secondaryLabelColor
            empty.font = NSFont.systemFont(ofSize: 12)
            tasksStack.addArrangedSubview(empty)
            return
        }
        for item in top {
            let btn = NSButton(checkboxWithTitle: item.title, target: self, action: #selector(toggleTask(_:)))
            btn.identifier = NSUserInterfaceItemIdentifier(item.id)
            btn.tag = item.version
            btn.isEnabled = !completing.contains(item.id)
            btn.font = NSFont.systemFont(ofSize: 13)
            tasksStack.addArrangedSubview(btn)
        }
    }

    // Chinese IME protection: NEVER submit or dismiss while composing pinyin/kanji marked text!
    func control(_ control: NSControl, textView: NSTextView, doCommandBy commandSelector: Selector) -> Bool {
        if textView.hasMarkedText() {
            return false
        }
        if commandSelector == #selector(NSResponder.insertNewline(_:)) {
            submitAction()
            return true
        }
        if commandSelector == #selector(NSResponder.cancelOperation(_:)) {
            hideAndRestoreFocus()
            return true
        }
        return false
    }

    @objc private func modeChanged() {
        let isChat = modeControl.selectedSegment == 1
        let isNote = modeControl.selectedSegment == 2
        planControl.isHidden = isChat || isNote
        pasteButton.isHidden = !(isChat || isNote)
        continueNote.isHidden = !isNote || savedNoteID == nil
        continueNote.state = .off
        submitButton.title = isNote ? "存入笔记" : (isChat ? "发给 AI" : "保存")
        if isNote {
            inputField.placeholderString = "写下想法，回车存入「速记」文件夹，默认私密"
        } else {
            inputField.placeholderString = isChat
                ? "输入自然语言（如：今晚八点提醒我开会），回车生成审批提案"
                : "输入待办标题，回车即保存（Esc 关闭）"
        }
        panel.makeFirstResponder(inputField)
    }

    @objc private func pasteClipboard() {
        if let str = NSPasteboard.general.string(forType: .string)?.trimmingCharacters(in: .whitespacesAndNewlines), !str.isEmpty {
            draftRevision += 1
            inputField.stringValue = str
        }
    }

    private func showError(_ error: Error) {
        statusLabel.textColor = .systemRed
        statusLabel.stringValue = error.localizedDescription
    }

    @objc private func submitAction() {
        let submitted = draft
        let text = submitted.text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, !busy else { return }
        busy = true
        submitButton.isEnabled = false
        let isChat = submitted.mode == 1
        let appendTo = continueNote.state == .on ? savedNoteID : nil
        continueNote.isEnabled = false
        let planDate = QuickDraft.planDate(submitted.plan)
        statusLabel.textColor = .secondaryLabelColor
        statusLabel.stringValue = isChat ? "正在生成 AI 提案…" : "保存中…"

        Task { @MainActor in
            defer {
                self.busy = false
                self.submitButton.isEnabled = true
                self.continueNote.isEnabled = true
                self.onRefresh()
            }
            do {
                let message: String
                var page: String?
                if submitted.mode == 2 {
                    let key = pendingNote?.text == text ? pendingNote?.requestId ?? UUID() : UUID()
                    self.pendingNote = (text, key)
                    if let appendTo {
                        self.savedNoteID = try await client.appendPrivateNote(appendTo, text: text).get()
                        message = "已续写上条私密速记"
                    } else {
                        self.savedNoteID = try await client.createNote(text: text, requestId: key).get()
                        message = "已存入「速记」并设为私密，点「打开笔记」继续编辑"
                    }
                    UserDefaults.standard.set(self.savedNoteID?.uuidString, forKey: "SoulStackLastQuickNote")
                    self.continueNote.isHidden = self.modeControl.selectedSegment != 2
                    self.continueNote.state = .off
                    self.pendingNote = nil
                    self.playFeedback("create")
                } else if isChat {
                    let reply = try await client.sendChat(text: text).get()
                    message = reply.summary ?? "AI 已回复，请在对话中查看"
                    page = reply.threadId.map { "chat/" + $0 } ?? "chat"
                } else {
                    let key = (pendingTask?.title == text && pendingTask?.planDate == planDate)
                        ? pendingTask?.requestId ?? UUID() : UUID()
                    self.pendingTask = (text, planDate, key)
                    message = try await client.createTask(title: text, planDate: planDate, requestId: key).get() + " ✓"
                    self.pendingTask = nil
                    self.playFeedback("create")
                }
                self.statusLabel.textColor = .systemGreen
                self.statusLabel.stringValue = message
                guard self.draft == submitted else { return }
                self.inputField.stringValue = ""
                if let page, self.panel.isVisible {
                    self.hideAndRestoreFocus()
                    self.client.openPage(page)
                }
            } catch {
                self.showError(error)
            }
        }
    }

    @objc private func toggleTask(_ sender: NSButton) {
        guard let id = sender.identifier?.rawValue,
              let task = latestSummary?.todayTasks.first(where: { $0.id == id && $0.version == sender.tag }),
              completing.insert(id).inserted else { return }
        sender.isEnabled = false
        Task { @MainActor in
            defer {
                self.completing.remove(id)
                self.onRefresh()
            }
            do {
                try await client.completeTask(task).get()
                self.playFeedback("complete")
                self.statusLabel.textColor = .systemGreen
                self.statusLabel.stringValue = "已完成：\(task.title)"
            } catch {
                sender.state = .off
                sender.isEnabled = true
                self.showError(error)
            }
        }
    }

    @objc private func openPending() {
        hideAndRestoreFocus()
        client.openPage("chat/pending")
    }

    @objc private func openHome() {
        hideAndRestoreFocus()
        client.openPage("today")
    }

    @objc private func openCalendar() {
        hideAndRestoreFocus()
        client.openPage("calendar")
    }

    @objc private func openNotes() {
        hideAndRestoreFocus()
        client.openPage(savedNoteID.map { "notes/" + $0.uuidString.lowercased() } ?? "notes")
    }

    @objc private func openVoice() {
        hideAndRestoreFocus()
        client.openPage("voice")
    }

    @objc private func chooseFocusMode(_ sender: NSButton) {
        guard !startingFocus else { return }
        let menu = NSMenu()
        let choices: [(QuickFocusMode, String)] = [
            (.relaxed, "宽松（默认）· 可拖动计时小窗"),
            (.strict, "严格 · 锁定 Soul Stack 并挂断语音通话"),
        ]
        for (mode, title) in choices {
            let item = menu.addItem(withTitle: title, action: #selector(startFocus(_:)), keyEquivalent: "")
            item.target = self
            item.representedObject = mode
        }
        menu.popUp(positioning: nil, at: NSPoint(x: 0, y: sender.bounds.maxY), in: sender)
    }

    @objc private func startFocus(_ sender: NSMenuItem) {
        guard !startingFocus, let mode = sender.representedObject as? QuickFocusMode else { return }
        startingFocus = true
        let submitted = draft
        Task { @MainActor in
            defer {
                self.startingFocus = false
                self.onRefresh()
            }
            do {
                try await client.startQuickPomodoro(focusMode: mode).get()
                guard self.panel.isVisible, submitted == self.draft else { return }
                self.playFeedback("start")
                self.hideAndRestoreFocus()
                self.client.openPage("learning")
            } catch {
                self.showError(error)
            }
        }
    }
}

// MARK: - App Delegate

@main
private final class MenuBarApp: NSObject, NSApplicationDelegate {
    private let lock = InstanceLock()
    private let client = LocalClient()
    private var statusItem: NSStatusItem!
    private var capture: QuickCaptureController!
    private var hotkeys: GlobalHotkeyManager!
    private var pollTimer: Timer?
    private var tickTimer: Timer?
    private var latestSummary: QuickSummary?
    private var focusEndsAt: Date?
    private var refreshTask: Task<Void, Never>?

    static func main() {
        let app = NSApplication.shared
        let delegate = MenuBarApp()
        app.delegate = delegate
        withExtendedLifetime(delegate) { app.run() }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        guard lock.acquire() else {
            NSApp.terminate(nil)
            return
        }
        NSApp.setActivationPolicy(.accessory)

        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        if let btn = statusItem.button {
            btn.image = NSImage(systemSymbolName: "square.stack.3d.up.fill", accessibilityDescription: "Soul Stack")
            btn.imagePosition = .imageLeading
        }

        capture = QuickCaptureController(client: client) { [weak self] in
            self?.refreshNow()
        }
        hotkeys = GlobalHotkeyManager { [weak self] in
            self?.capture.toggle()
        }

        rebuildMenu()
        refreshNow()

        pollTimer = Timer.scheduledTimer(withTimeInterval: 5.0, repeats: true) { [weak self] _ in
            self?.refreshNow(periodic: true)
        }
        tickTimer = Timer.scheduledTimer(withTimeInterval: 1.0, repeats: true) { [weak self] _ in
            self?.updateStatusTitle()
        }
        NSWorkspace.shared.notificationCenter.addObserver(
            self,
            selector: #selector(systemDidWake),
            name: NSWorkspace.didWakeNotification,
            object: nil
        )
    }

    @objc private func systemDidWake() {
        refreshNow()
    }

    private func refreshNow(periodic: Bool = false) {
        if periodic, refreshTask != nil { return }
        refreshTask?.cancel()
        refreshTask = Task { @MainActor in
            let summary = await client.fetchSummary()
            guard !Task.isCancelled else { return }
            self.refreshTask = nil
            self.latestSummary = summary
            if let iso = summary?.focus?.phaseEndsAt, summary?.focus?.status == "running" {
                let parser = ISO8601DateFormatter()
                parser.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
                self.focusEndsAt = parser.date(from: iso) ?? ISO8601DateFormatter().date(from: iso)
            } else {
                self.focusEndsAt = nil
            }
            self.capture.update(summary: summary)
            self.updateStatusTitle()
            self.rebuildMenu()
        }
    }

    private func updateStatusTitle() {
        guard let btn = statusItem.button else { return }
        if let end = focusEndsAt {
            let rem = max(0, Int(end.timeIntervalSinceNow.rounded(.up)))
            btn.title = String(format: " %02d:%02d", rem / 60, rem % 60)
            return
        }
        guard let s = latestSummary else {
            btn.title = " 离线"
            return
        }
        if s.pendingApprovals > 0 {
            btn.title = " \(s.pendingApprovals)待批"
        } else if s.todayCount > 0 {
            btn.title = " \(s.todayCount)"
        } else {
            btn.title = ""
        }
    }

    private func rebuildMenu() {
        let menu = NSMenu()

        let quickItem = NSMenuItem(title: "极速录入 / 浮窗（\(hotkeys.preset.title)）", action: #selector(openCapture), keyEquivalent: "")
        quickItem.target = self
        menu.addItem(quickItem)

        if let conflict = hotkeys.conflictMessage {
            let warn = NSMenuItem(title: "⚠ \(conflict)", action: nil, keyEquivalent: "")
            warn.isEnabled = false
            menu.addItem(warn)
        }

        menu.addItem(.separator())

        if let s = latestSummary {
            let badge = s.dayInfo?.badge.map { " [\($0)\(s.dayInfo?.name.map { "·" + $0 } ?? "")]" } ?? ""
            let info = NSMenuItem(
                title: "\(s.today)\(badge) · 今日 \(s.todayCount) 待办 · \(s.pendingApprovals) 待审批",
                action: nil,
                keyEquivalent: ""
            )
            info.isEnabled = false
            menu.addItem(info)
            if s.pendingApprovals > 0 {
                let pendingItem = NSMenuItem(title: "处理待审批提案（\(s.pendingApprovals)）", action: #selector(openPendingPage), keyEquivalent: "")
                pendingItem.target = self
                menu.addItem(pendingItem)
            }
        } else {
            let off = NSMenuItem(title: "Soul Stack 本机服务离线", action: nil, keyEquivalent: "")
            off.isEnabled = false
            menu.addItem(off)
        }

        menu.addItem(.separator())
        let navItems: [(String, Selector)] = [
            ("打开今天", #selector(openTodayPage)),
            ("打开统一日历", #selector(openCalendarPage)),
            ("实时语音对话", #selector(openVoicePage)),
            ("会议录音与转写", #selector(openMeetingsPage)),
            ("打开对话", #selector(openChatPage)),
            ("打开笔记库", #selector(openNotesPage)),
            ("打开学习与番茄钟", #selector(openLearningPage)),
        ]
        for (label, sel) in navItems {
            let item = NSMenuItem(title: label, action: sel, keyEquivalent: "")
            item.target = self
            menu.addItem(item)
        }

        menu.addItem(.separator())
        let hotkeyRoot = NSMenuItem(title: "全局快捷键", action: nil, keyEquivalent: "")
        let sub = NSMenu()
        for preset in HotkeyPreset.allCases {
            let item = NSMenuItem(title: preset.title, action: #selector(selectHotkey(_:)), keyEquivalent: "")
            item.target = self
            item.representedObject = preset.rawValue
            item.state = hotkeys.preset == preset ? .on : .off
            sub.addItem(item)
        }
        hotkeyRoot.submenu = sub
        menu.addItem(hotkeyRoot)
        let sounds = NSMenuItem(title: "浮窗操作音效", action: #selector(toggleFeedback), keyEquivalent: "")
        sounds.target = self
        sounds.state = capture.feedbackEnabled ? .on : .off
        menu.addItem(sounds)

        menu.addItem(.separator())
        let quit = NSMenuItem(title: "退出菜单栏助手", action: #selector(quitApp), keyEquivalent: "q")
        quit.target = self
        menu.addItem(quit)

        statusItem.menu = menu
    }

    @objc private func openCapture() { capture.toggle() }
    @objc private func toggleFeedback() {
        capture.feedbackEnabled.toggle()
        rebuildMenu()
    }
    @objc private func openPendingPage() { client.openPage("chat/pending") }
    @objc private func openTodayPage() { client.openPage("today") }
    @objc private func openCalendarPage() { client.openPage("calendar") }
    @objc private func openMeetingsPage() { client.openPage("meetings") }
    @objc private func openVoicePage() { client.openPage("voice") }
    @objc private func openNotesPage() { client.openPage("notes") }
    @objc private func openChatPage() { client.openPage("chat") }
    @objc private func openLearningPage() { client.openPage("learning") }
    @objc private func selectHotkey(_ sender: NSMenuItem) {
        if let raw = sender.representedObject as? String, let p = HotkeyPreset(rawValue: raw) {
            hotkeys.register(p)
            rebuildMenu()
        }
    }
    @objc private func quitApp() { NSApp.terminate(nil) }
}
