import AppKit
import WebKit

extension NSMenu {
    @discardableResult
    fileprivate func entry(
        _ title: String, _ action: Selector, key: String = "", target: AnyObject? = nil,
        modifiers: NSEvent.ModifierFlags = [.command]
    ) -> NSMenuItem {
        let item = addItem(withTitle: title, action: action, keyEquivalent: key)
        item.target = target
        item.keyEquivalentModifierMask = modifiers
        return item
    }
    fileprivate func group(_ name: String) -> NSMenu {
        let parent = NSMenuItem()
        let sub = NSMenu(title: name)
        parent.submenu = sub
        addItem(parent)
        return sub
    }
    fileprivate func divider() { addItem(.separator()) }
}

extension Desktop: NSMenuDelegate {
    func installMenus() {
        let bar = NSMenu()
        let app = bar.group("SoulStack")
        app.entry("关于 SoulStack", #selector(NSApplication.orderFrontStandardAboutPanel(_:)), target: NSApp)
        app.divider()
        app.entry("自定义顶部导航…", #selector(customize), key: ",", target: self)
        app.divider()
        NSApp.servicesMenu = app.group("服务")
        app.divider()
        app.entry("隐藏 SoulStack", #selector(NSApplication.hide(_:)), key: "h", target: NSApp)
        app.entry(
            "隐藏其他", #selector(NSApplication.hideOtherApplications(_:)), key: "h",
            target: NSApp, modifiers: [.command, .option])
        app.entry("全部显示", #selector(NSApplication.unhideAllApplications(_:)), target: NSApp)
        app.divider()
        app.entry("退出 SoulStack", #selector(NSApplication.terminate(_:)), key: "q", target: NSApp)

        let file = bar.group("文件")
        file.entry("新建笔记", #selector(newNote), key: "n", target: self)
        file.entry("从剪贴板摘录到笔记…", #selector(pasteNote), target: self)
        file.entry("新建会议录音…", #selector(newRecording), key: "r", target: self, modifiers: [.command, .option])
        file.entry(
            "在浏览器中打开此页", #selector(openInBrowser), key: "b",
            target: self, modifiers: [.command, .shift])
        file.divider()
        file.entry("关闭窗口", #selector(NSWindow.performClose(_:)), key: "w")

        let edit = bar.group("编辑")
        edit.entry("撤销", Selector(("undo:")), key: "z")
        edit.entry("重做", Selector(("redo:")), key: "z", modifiers: [.command, .shift])
        edit.divider()
        edit.entry("剪切", #selector(NSText.cut(_:)), key: "x")
        edit.entry("复制", #selector(NSText.copy(_:)), key: "c")
        edit.entry("粘贴", #selector(NSText.paste(_:)), key: "v")
        edit.entry(
            "粘贴并匹配样式", #selector(NSTextView.pasteAsPlainText(_:)), key: "v",
            modifiers: [.command, .option, .shift])
        edit.entry("删除", #selector(NSText.delete(_:)))
        edit.entry("全选", #selector(NSText.selectAll(_:)), key: "a")
        edit.divider()
        edit.entry("全局搜索", #selector(searchWorkspace), key: "k", target: self)

        let view = bar.group("显示")
        view.entry("重新载入", #selector(reloadWorkspace), key: "r", target: self)
        view.divider()
        view.entry("放大", #selector(changeZoom(_:)), key: "=", target: self).tag = 1
        view.entry("缩小", #selector(changeZoom(_:)), key: "-", target: self).tag = -1
        view.entry("实际大小", #selector(changeZoom(_:)), key: "0", target: self)
        view.divider()
        view.entry("切换全屏", #selector(NSWindow.toggleFullScreen(_:)), key: "f", modifiers: [.command, .control])

        let go = bar.group("前往")
        go.delegate = self
        go.entry("后退", #selector(back), key: "[", target: self)
        go.entry("前进", #selector(forward), key: "]", target: self)
        go.divider()
        for (name, page) in [
            ("今天", "today"), ("笔记", "notes"), ("待办", "tasks"), ("待办日历", "tasks/calendar"),
            ("对话", "chat"), ("语音通话", "voice"), ("会议", "meetings"),
        ] {
            go.entry(name, #selector(showPage(_:)), target: self).representedObject = page
        }
        go.divider()
        for i in 1...8 {
            go.entry("固定按钮 \(i)", #selector(choosePin(_:)), key: String(i), target: self).tag = i
        }

        let windows = bar.group("窗口")
        windows.entry("最小化", #selector(NSWindow.performMiniaturize(_:)), key: "m")
        windows.entry("缩放", #selector(NSWindow.performZoom(_:)))
        windows.divider()
        windows.entry("显示工作区", #selector(showWindow), target: self)
        NSApp.windowsMenu = windows

        let help = bar.group("帮助")
        help.entry("SoulStack 使用说明", #selector(openGuide), target: self)
        help.entry("在访达中显示日志", #selector(showLogs), target: self)
        NSApp.helpMenu = help
        NSApp.mainMenu = bar
    }

    func menuWillOpen(_ menu: NSMenu) {
        guard loaded, workspace.isWorkspace(web.url) else { return }
        let script =
            "Array.from(document.querySelectorAll('.dock a[data-port]'), a => a.getAttribute('aria-label'))"
        web.evaluateJavaScript(script) { value, _ in
            guard let labels = value as? [String] else { return }
            for entry in menu.items where entry.action == #selector(Desktop.choosePin(_:)) {
                let i = entry.tag - 1
                entry.title = labels.indices.contains(i) ? labels[i] : "未固定"
                entry.allowsKeyEquivalentWhenHidden = true
                entry.isHidden = !labels.indices.contains(i)
            }
        }
    }

    @objc private func customize() { command("customize") }
    @objc private func newRecording() { command("new-recording") }
    @objc private func newNote() { command("new-note") }
    @objc private func searchWorkspace() { command("search") }
    @objc private func back() { if web.canGoBack { command("back") } }
    @objc private func forward() { if web.canGoForward { command("forward") } }
    @objc private func choosePin(_ sender: NSMenuItem) { command("pin", index: sender.tag - 1) }
    @objc private func showPage(_ sender: NSMenuItem) {
        if let page = sender.representedObject as? String { command("route", route: page) }
    }
    @objc private func changeZoom(_ sender: NSMenuItem) {
        web.pageZoom = sender.tag == 0 ? 1 : min(1.6, max(0.7, web.pageZoom + CGFloat(sender.tag) * 0.1))
        UserDefaults.standard.set(web.pageZoom, forKey: "PageZoom")
    }
    @objc private func openInBrowser() {
        guard let url = web.url, workspace.isWorkspace(url), loaded else { return }
        NSWorkspace.shared.open(url)
    }
    @objc private func openGuide() {
        if let url = Bundle.main.url(forResource: "SoulStack", withExtension: "txt") {
            NSWorkspace.shared.open(url)
        }
    }
}
