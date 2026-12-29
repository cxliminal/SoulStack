import AppKit
import WebKit

extension Desktop: WKNavigationDelegate, WKUIDelegate {
    private func local(_ origin: WKSecurityOrigin) -> Bool {
        origin.protocol == workspace.origin.scheme && origin.host == workspace.origin.host
            && origin.port == workspace.origin.port
    }

    func webView(
        _ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        guard let url = action.request.url else {
            decisionHandler(.cancel)
            return
        }
        let fromWorkspace = workspace.isWorkspace(webView.url) && local(action.sourceFrame.securityOrigin)
        if action.shouldPerformDownload {
            decisionHandler(fromWorkspace && workspace.allowedDownload(url) ? .download : .cancel)
            return
        }
        if let frame = action.targetFrame, !frame.isMainFrame {
            let preview = workspace.allowedDownload(url) || url.absoluteString == "about:blank"
            decisionHandler(preview ? .allow : .cancel)
            return
        }
        if workspace.isWorkspace(url) {
            if action.targetFrame == nil {
                decisionHandler(.cancel)
                if fromWorkspace { NSWorkspace.shared.open(url) }
            } else {
                decisionHandler(.allow)
            }
            return
        }
        if fromWorkspace && workspace.allowedDownload(url) && action.request.httpMethod == "GET" {
            decisionHandler(.download)
            return
        }
        decisionHandler(.cancel)
        // Only deliberate link clicks may leave the embedded workspace.
        guard fromWorkspace, action.navigationType == .linkActivated,
            ["http", "https", "mailto"].contains(url.scheme?.lowercased() ?? ""),
            url.user == nil && url.password == nil
        else { return }
        #if DESKTOP_TEST
            tester.externalLink = url
        #else
            NSWorkspace.shared.open(url)
        #endif
    }

    func webView(
        _ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
        decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void
    ) {
        if response.isForMainFrame {
            guard workspace.isWorkspace(response.response.url),
                let http = response.response as? HTTPURLResponse, http.statusCode == 200,
                http.mimeType == "text/html"
            else {
                decisionHandler(.cancel)
                if !loaded { showError("本机服务未能返回工作区，请稍后重试。") }
                return
            }
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        meetingAudio.stop()
        voiceSnapshot.cancel()
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        if !loaded && workspace.isWorkspace(webView.url) { didLoad() }
    }

    private func loadFailed(_ error: Error) {
        let cause = error as NSError
        if cause.code == NSURLErrorCancelled || (cause.domain == WKError.errorDomain && cause.code == 102) {
            return
        }
        if !loaded { showError("无法载入 SoulStack，请检查本机服务后重试。") }
    }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        loadFailed(error)
    }
    func webView(
        _ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error
    ) {
        loadFailed(error)
    }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        showError("工作区进程已停止，请重新连接。")
    }

    func webView(
        _ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
        initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void
    ) {
        guard frame.isMainFrame, local(frame.securityOrigin) else {
            completionHandler(nil)
            return
        }
        let panel = NSOpenPanel()
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.canChooseFiles = !parameters.allowsDirectories
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.resolvesAliases = true
        panel.beginSheetModal(for: window) { result in
            completionHandler(result == .OK ? panel.urls : nil)
        }
    }

    func webView(
        _ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
        initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
        decisionHandler: @escaping (WKPermissionDecision) -> Void
    ) {
        #if DESKTOP_TEST
        decisionHandler(.deny)
        #else
        let voicePage = webView.url?.fragment?.split(separator: "/").first == "voice"
        let requested = type == .microphone || (type == .camera && voicePage && webView === web)
        let canPrompt = requested && frame.isMainFrame && local(origin) && local(frame.securityOrigin)
        decisionHandler(canPrompt ? .prompt : .deny)
        #endif
    }

    private func alert(_ text: String) -> NSAlert {
        let box = NSAlert()
        box.messageText = "SoulStack"
        box.informativeText = String(text.prefix(2500))
        box.addButton(withTitle: "确定")
        return box
    }
    func webView(
        _ webView: WKWebView, runJavaScriptAlertPanelWithMessage text: String,
        initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void
    ) {
        guard frame.isMainFrame, local(frame.securityOrigin) else {
            completionHandler()
            return
        }
        alert(text).beginSheetModal(for: window) { _ in completionHandler() }
    }
    func webView(
        _ webView: WKWebView, runJavaScriptConfirmPanelWithMessage text: String,
        initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void
    ) {
        guard frame.isMainFrame, local(frame.securityOrigin) else {
            completionHandler(false)
            return
        }
        let box = alert(text)
        box.addButton(withTitle: "取消")
        box.beginSheetModal(for: window) { completionHandler($0 == .alertFirstButtonReturn) }
    }
    func webView(
        _ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt text: String,
        defaultText: String?, initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping (String?) -> Void
    ) {
        guard frame.isMainFrame, local(frame.securityOrigin) else {
            completionHandler(nil)
            return
        }
        let box = alert(text)
        let input = NSTextField(frame: NSRect(x: 0, y: 0, width: 310, height: 25))
        input.stringValue = defaultText ?? ""
        box.accessoryView = input
        box.addButton(withTitle: "取消")
        box.window.initialFirstResponder = input
        box.beginSheetModal(for: window) { result in
            completionHandler(result == .alertFirstButtonReturn ? input.stringValue : nil)
        }
    }
}

extension Desktop: WKScriptMessageHandlerWithReply {
    func userContentController(
        _ controller: WKUserContentController, didReceive message: WKScriptMessage,
        replyHandler: @escaping (Any?, String?) -> Void
    ) {
        if message.name == "soulLocation", message.frameInfo.isMainFrame,
            local(message.frameInfo.securityOrigin), let browser = message.webView, browser === web,
            workspace.isWorkspace(browser.url) {
            guard let body = message.body as? [String: String], body["action"] == "request" else {
                replyHandler(nil, "无效的定位请求。")
                return
            }
            locationBridge.request(userInitiated: body["source"] == "user", replyHandler: replyHandler)
            return
        }
        if message.name == "soulVoiceFrame", message.frameInfo.isMainFrame, local(message.frameInfo.securityOrigin),
            let browser = message.webView, browser === web, workspace.isWorkspace(browser.url),
            let body = message.body as? [String: String], let id = body["id"], UUID(uuidString: id) != nil {
            if body["action"] == "cancel" {
                voiceSnapshot.cancel(id)
                replyHandler(true, nil)
            } else if loaded, window.isVisible, !window.isMiniaturized,
                      browser.url?.fragment?.split(separator: "/").first == "voice" {
                if body["action"] == "frame" {
                    replyHandler(voiceSnapshot.frame(id), nil)
                } else if window.attachedSheet == nil, let action = body["action"], ["capture", "preview"].contains(action) {
                    voiceSnapshot.begin(id, preview: action == "preview", replyHandler: replyHandler)
                } else { replyHandler(nil, "当前无法选择窗口。") }
            } else { replyHandler(nil, "请从语音对话页选择窗口。") }
            return
        }
        if message.name == "soulMeetingAudio", message.frameInfo.isMainFrame,
            local(message.frameInfo.securityOrigin), let browser = message.webView, browser === web,
            workspace.isWorkspace(browser.url), let body = message.body as? [String: String],
            let id = body["id"], UUID(uuidString: id) != nil {
            if body["action"] == "stop" {
                meetingAudio.stop(id)
                replyHandler(true, nil)
            } else if body["action"] == "pause" || body["action"] == "resume" {
                do {
                    try meetingAudio.setPaused(body["action"] == "pause", id: id)
                    replyHandler(true, nil)
                } catch { replyHandler(nil, error.localizedDescription) }
            } else if body["action"] == "start", loaded, window.attachedSheet == nil,
                      browser.url?.fragment?.hasPrefix("meetings/") == true {
                do {
                    try meetingAudio.start(id, in: browser)
                    replyHandler(true, nil)
                } catch { replyHandler(nil, error.localizedDescription) }
            } else { replyHandler(nil, "请从已授权的会议录音页开始。") }
            return
        }
        guard message.frameInfo.isMainFrame,
            local(message.frameInfo.securityOrigin), let browser = message.webView,
            workspace.isWorkspace(browser.url), window.attachedSheet == nil
        else {
            replyHandler(nil, "当前窗口无法执行此操作。")
            return
        }
        if message.name == "enterSoulFullscreen" || message.name == "exitSoulFullscreen" {
            guard loaded, browser === web, requestWindowFullscreen(message.name == "enterSoulFullscreen") else {
                replyHandler(nil, "请等窗口切换完成后再试。")
                return
            }
            replyHandler(true, nil)
            return
        }
        guard message.name == "printSoulNote" else {
            replyHandler(nil, "未知窗口操作。")
            return
        }
        let settings = NSPrintInfo.shared.copy() as! NSPrintInfo
        settings.horizontalPagination = .fit
        settings.verticalPagination = .automatic
        settings.isVerticallyCentered = false
        let job = browser.printOperation(with: settings)
        job.showsPrintPanel = true
        replyHandler(job.run(), nil)
    }
}
