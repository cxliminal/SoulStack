import AppKit
import WebKit

// Receive the side buttons before WKContentView swallows them. Send one
// workspace action per press, keeping middle clicks and other windows intact.
final class WorkspaceWindow: NSWindow {
    var navigate: ((String) -> Void)?

    override func sendEvent(_ event: NSEvent) {
        if (event.type == .otherMouseDown || event.type == .otherMouseUp),
           event.buttonNumber == 3 || event.buttonNumber == 4 {
            if event.type == .otherMouseDown && attachedSheet == nil {
                navigate?(event.buttonNumber == 3 ? "back" : "forward")
            }
            return
        }
        super.sendEvent(event)
    }
}

@main @MainActor
final class Desktop: NSObject, NSApplicationDelegate, NSWindowDelegate {
    let service = LocalService()
    let meetingAudio = SystemAudio()
    let voiceSnapshot = VoiceSnapshot()
    lazy var locationBridge = LocationBridge()
    var workspace: Workspace { service.workspace }
    var window: NSWindow!
    var web: WKWebView!
    let status = NSView()
    private let spinner = NSProgressIndicator()
    private let message = NSTextField(wrappingLabelWithString: "")
    private let recovery = NSStackView()
    private var startup: Task<Void, Never>?
    private var checkingClose = false
    private var fullscreenTarget: Bool?
    private var requestedPage: String?
    private var launched = false
    var loaded = false
    var transfers = [ObjectIdentifier: Transfer]()
    #if DESKTOP_TEST
        var tester: DesktopTest!
    #endif

    static func main() {
        let app = NSApplication.shared
        let desktop = Desktop()
        #if DESKTOP_TEST
            app.setActivationPolicy(.accessory)
        #else
            app.setActivationPolicy(.regular)
        #endif
        app.delegate = desktop
        withExtendedLifetime(desktop) { app.run() }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        installMenus()
        #if !DESKTOP_TEST
            NSApp.servicesProvider = self
        #endif
        makeWindow()
        launched = true
        #if DESKTOP_TEST
            window.ignoresMouseEvents = true
            // A fully occluded QA window pauses WebKit animations and gesture handling.
            window.alphaValue = 0.08
            window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
            window.level = .floating
            window.orderFrontRegardless()
            tester = DesktopTest(app: self)
            tester.start()
        #else
            showWindow()
        #endif
        loadWorkspace()
    }

    private func makeWindow() {
        let available = NSScreen.main?.visibleFrame.size ?? NSSize(width: 1440, height: 900)
        let rect = NSRect(
            x: 0, y: 0, width: min(1460, available.width * 0.94),
            height: min(948, available.height * 0.91))
        let mainWindow = WorkspaceWindow(
            contentRect: rect, styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered, defer: false)
        mainWindow.navigate = { [weak self] action in
            self?.sendToWorkspace(["action": action])
        }
        window = mainWindow
        window.title = "SoulStack"
        window.titlebarAppearsTransparent = true
        window.isReleasedWhenClosed = false
        window.tabbingMode = .disallowed
        window.collectionBehavior = [.fullScreenPrimary]
        window.contentMinSize = NSSize(width: min(880, available.width), height: min(550, available.height - 48))
        window.delegate = self
        window.center()
        #if !DESKTOP_TEST
            window.setFrameAutosaveName("Workspace")
        #endif

        let config = WKWebViewConfiguration()
        config.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "printSoulNote")
        config.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "enterSoulFullscreen")
        config.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "exitSoulFullscreen")
        config.applicationNameForUserAgent = "SoulStackDesktop/1"
        config.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "soulMeetingAudio")
        config.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "soulVoiceFrame")
        config.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "soulLocation")
        config.preferences.isElementFullscreenEnabled = true
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        #if DESKTOP_TEST
            config.websiteDataStore = .nonPersistent()
            config.preferences.inactiveSchedulingPolicy = .none
            let diagnostic = """
                    window.desktopErrors = []
                    // Resolve the fixture coordinates locally, including on cold launch and reload.
                    const fetchResource = window.fetch.bind(window)
                    window.fetch = (resource, options) => {
                        const url = new URL(resource.url || resource, location.href)
                        if (url.hostname === 'api.bigdatacloud.net') {
                            return Promise.resolve(Response.json({ city: '测试城市' }))
                        }
                        if (url.hostname === 'api.open-meteo.com') {
                            return Promise.resolve(Response.json({
                                current: { temperature_2m: 19, weather_code: 0, is_day: 1 }
                            }))
                        }
                        return fetchResource(resource, options)
                    }
                    window.addEventListener('error', e => desktopErrors.push(e.message || e.target.src || e.target.href || 'resource error'), true)
                    window.addEventListener('unhandledrejection', e => desktopErrors.push(String(e.reason)))
                    const oldError = console.error
                    console.error = (...args) => { desktopErrors.push(String(args).slice(0,300)); oldError(...args) }
                """
            config.userContentController.addUserScript(
                WKUserScript(source: diagnostic, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        #else
            config.websiteDataStore = .default()
        #endif
        let browser = WorkspaceWebView(frame: .zero, configuration: config)
        // WebKit's interactive history layer can be a flat color after a
        // resize. Leave the live document in place until the gesture commits.
        browser.allowsBackForwardNavigationGestures = false
        browser.historySwipe = { [weak self] step, origin in
            self?.sendToWorkspace([
                "action": "historySwipe", "step": step, "x": origin.x, "y": origin.y,
            ])
        }
        web = browser
        web.uiDelegate = self
        web.navigationDelegate = self
        web.allowsMagnification = true
        if let saved = UserDefaults.standard.object(forKey: "PageZoom") as? Double, (0.7...1.6).contains(saved) {
            web.pageZoom = saved
        }

        let content = window.contentView!
        for view in [web!, status] {
            content.addSubview(view)
            view.translatesAutoresizingMaskIntoConstraints = false
            NSLayoutConstraint.activate([
                view.leadingAnchor.constraint(equalTo: content.leadingAnchor),
                view.trailingAnchor.constraint(equalTo: content.trailingAnchor),
                view.topAnchor.constraint(equalTo: content.topAnchor),
                view.bottomAnchor.constraint(equalTo: content.bottomAnchor),
            ])
        }
        status.wantsLayer = true
        status.layer?.backgroundColor = NSColor.windowBackgroundColor.cgColor
        let icon = NSImageView(image: NSApp.applicationIconImage)
        icon.imageScaling = .scaleProportionallyUpOrDown
        icon.setAccessibilityElement(false)
        icon.widthAnchor.constraint(equalToConstant: 88).isActive = true
        icon.heightAnchor.constraint(equalTo: icon.widthAnchor).isActive = true
        message.alignment = .center
        message.textColor = .secondaryLabelColor
        message.preferredMaxLayoutWidth = 420
        spinner.style = .spinning
        spinner.controlSize = .small
        spinner.isDisplayedWhenStopped = false
        recovery.addArrangedSubview(NSButton(title: "查看日志", target: self, action: #selector(showLogs)))
        let retry = NSButton(title: "重新连接", target: self, action: #selector(retryLoad))
        retry.keyEquivalent = "\r"
        recovery.addArrangedSubview(retry)
        let stack = NSStackView(views: [icon, message, spinner, recovery])
        stack.orientation = .vertical
        stack.alignment = .centerX
        stack.spacing = 14
        stack.translatesAutoresizingMaskIntoConstraints = false
        status.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.centerXAnchor.constraint(equalTo: status.centerXAnchor),
            stack.centerYAnchor.constraint(equalTo: status.centerYAnchor),
            stack.widthAnchor.constraint(lessThanOrEqualToConstant: 460),
        ])
    }

    func loadWorkspace() {
        startup?.cancel()
        loaded = false
        status.isHidden = false
        web.isHidden = true
        message.stringValue = "正在连接本机工作区…"
        recovery.isHidden = true
        spinner.startAnimation(nil)
        startup = Task {
            let error = await service.connect()
            guard !Task.isCancelled else { return }
            if let error {
                showError(error)
                return
            }
            var parts = URLComponents(url: workspace.origin, resolvingAgainstBaseURL: false)!
            parts.fragment = requestedPage ?? (workspace.isWorkspace(web.url) ? web.url?.fragment : nil)
            requestedPage = nil
            web.isHidden = false
            web.load(URLRequest(url: parts.url!, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 25))
        }
    }

    func didLoad() {
        startup?.cancel()
        startup = Task {
            do {
                // didFinish can precede the first state request and React mount.
                let script = """
                    for (let i = 0; i < 160; ++i) {
                      if (document.querySelector('.dock .launcher')) return true
                      if (document.querySelector('[role=alert]')) break
                      await new Promise(done => setTimeout(done, 100))
                    }
                    return false
                    """
                let ready = try await web.callAsyncJavaScript(script, arguments: [:], in: nil, contentWorld: .page)
                guard !Task.isCancelled else { return }
                guard ready as? Bool == true else {
                    showError("工作区未能载入。请检查本机服务和数据库状态后重试。")
                    return
                }
                loaded = true
                syncWindowFullscreen(window.styleMask.contains(.fullScreen))
                spinner.stopAnimation(nil)
                status.isHidden = true
                window.makeFirstResponder(web)
                if let page = requestedPage {
                    requestedPage = nil
                    command("route", route: page)
                }
                #if DESKTOP_TEST
                    tester.didLoad()
                #else
                    NSLog("SoulStack workspace ready")
                #endif
            } catch {
                guard !Task.isCancelled else { return }
                showError("载入工作区时发生错误。请重新连接。")
            }
        }
    }

    func showError(_ text: String) {
        meetingAudio.stop()
        voiceSnapshot.cancel()
        loaded = false
        spinner.stopAnimation(nil)
        web.isHidden = true
        status.isHidden = false
        message.stringValue = text
        recovery.isHidden = false
        #if DESKTOP_TEST
            tester?.fail(text)
        #endif
    }

    @objc func showWindow() {
        if window.isMiniaturized { window.deminiaturize(nil) }
        #if DESKTOP_TEST
            window.orderFrontRegardless()
        #else
            window.makeKeyAndOrderFront(nil)
            NSApp.activate(ignoringOtherApps: true)
        #endif
    }

    @objc func showLogs() {
        let path = FileManager.default.fileExists(atPath: service.logs.path) ? service.logs : workspace.data
        NSWorkspace.shared.open(path)
    }
    @objc func retryLoad() { if !loaded { loadWorkspace() } }

    func application(_ application: NSApplication, open urls: [URL]) {
        guard let page = urls.compactMap(DesktopLinks.route).last else { return }
        if launched { showWindow() }
        if loaded { command("route", route: page) } else { requestedPage = page }
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if launched { showWindow() }
        return true
    }

    func applicationDidBecomeActive(_ notification: Notification) {
        guard launched && loaded && !checkingClose && !service.ownsService else { return }
        // If a background service stopped while the app was hidden, reconnect
        // without reloading the document or interrupting any draft.
        Task {
            guard await service.probe() == .offline, loaded, !checkingClose else { return }
            if await service.connect() == nil && loaded && workspace.isWorkspace(web.url) {
                _ = try? await web.evaluateJavaScript("window.dispatchEvent(new Event('focus'));void 0")
            }
        }
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        if web.microphoneCaptureState == .active || web.cameraCaptureState == .active || meetingAudio.active || voiceSnapshot.active {
            let alert = NSAlert()
            alert.messageText = "正在使用录音或通话画面"
            alert.informativeText = "隐藏后会议录音或语音通话可能仍在继续。"
            alert.addButton(withTitle: "返回工作区")
            alert.addButton(withTitle: "隐藏窗口")
            if alert.runModal() != .alertSecondButtonReturn { return false }
        }
        voiceSnapshot.cancel()
        sender.orderOut(nil)
        return false
    }

    // AppKit also receives requests from the green button and control-command-F.
    // A repeated click during a Space animation must not reverse the transition.
    func requestWindowFullscreen(_ active: Bool) -> Bool {
        if let fullscreenTarget { return fullscreenTarget == active }
        if window.styleMask.contains(.fullScreen) == active {
            syncWindowFullscreen(active)
        } else {
            window.toggleFullScreen(nil)
        }
        return true
    }

    func windowDidMiniaturize(_ notification: Notification) { voiceSnapshot.cancel() }

    func windowWillEnterFullScreen(_ notification: Notification) {
        fullscreenTarget = true
    }

    func windowWillExitFullScreen(_ notification: Notification) {
        fullscreenTarget = false
    }

    func windowDidEnterFullScreen(_ notification: Notification) {
        fullscreenTarget = nil
        syncWindowFullscreen(true)
    }

    func windowDidExitFullScreen(_ notification: Notification) {
        fullscreenTarget = nil
        syncWindowFullscreen(false)
    }

    func windowDidFailToEnterFullScreen(_ window: NSWindow) {
        fullscreenTarget = nil
        syncWindowFullscreen(window.styleMask.contains(.fullScreen))
    }

    func windowDidFailToExitFullScreen(_ window: NSWindow) {
        fullscreenTarget = nil
        syncWindowFullscreen(window.styleMask.contains(.fullScreen))
    }

    private func syncWindowFullscreen(_ active: Bool) {
        guard loaded, workspace.isWorkspace(web.url) else { return }
        let script = """
            document.documentElement.toggleAttribute('data-mac-fullscreen', active)
            document.dispatchEvent(new Event('soulstack:window-fullscreen'))
            """
        web.callAsyncJavaScript(
            script, arguments: ["active": active], in: nil, in: .page, completionHandler: nil)
    }

    func command(_ action: String, index: Int = -1, route: String = "") {
        guard action != "route" || DesktopLinks.valid(route) else { return }
        sendToWorkspace(["action": action, "index": index, "route": route], show: true)
    }

    private func sendToWorkspace(_ detail: [String: Any], show: Bool = false) {
        guard loaded, workspace.isWorkspace(web.url), window.attachedSheet == nil else { return }
        if show && (!window.isVisible || window.isMiniaturized) { showWindow() }
        let script = "window.dispatchEvent(new CustomEvent('soulstack:desktop',{detail}))"
        web.callAsyncJavaScript(
            script, arguments: ["detail": detail],
            in: nil, in: .page, completionHandler: nil)
    }

    private func mayLeave(verb: String) async -> Bool {
        var warnings = [String]()
        if loaded && workspace.isWorkspace(web.url) {
            let script = """
                const warnings = []
                window.dispatchEvent(new CustomEvent('soulstack:check-close',{detail:{warnings}}))
                return warnings
                """
            do {
                let result = try await web.callAsyncJavaScript(script, arguments: [:], in: nil, contentWorld: .page)
                warnings = result as? [String] ?? []
            } catch { warnings = ["无法确认是否还有未保存的修改。"] }
        }
        if !transfers.isEmpty { warnings.append("下载尚未完成。") }
        if web.microphoneCaptureState == .active && warnings.isEmpty { warnings.append("麦克风仍在使用。") }
        if warnings.isEmpty { return true }
        showWindow()
        let alert = NSAlert()
        alert.messageText = "确认要\(verb)吗？"
        alert.informativeText = warnings.joined(separator: "\n")
        alert.addButton(withTitle: "取消")
        alert.addButton(withTitle: "仍要\(verb)")
        return alert.runModal() == .alertSecondButtonReturn
    }

    @objc func reloadWorkspace() {
        guard !checkingClose && window.attachedSheet == nil else { return }
        checkingClose = true
        Task {
            defer { checkingClose = false }
            if await mayLeave(verb: "重新载入") { loadWorkspace() }
        }
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard !checkingClose && window?.attachedSheet == nil else { return .terminateCancel }
        if !launched { return .terminateNow }
        checkingClose = true
        Task {
            let quit = await mayLeave(verb: "退出")
            if quit {
                startup?.cancel()
                meetingAudio.stop()
                voiceSnapshot.cancel()
                await service.stopOwned()
            }
            checkingClose = false
            sender.reply(toApplicationShouldTerminate: quit)
        }
        return .terminateLater
    }
}
