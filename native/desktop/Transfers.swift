import AppKit
import WebKit

// WKDownload requires a nonexistent path. Always write a sibling temporary
// file first, preserving any user-approved replacement until the transfer ends.
struct Transfer {
    let temporary: URL
    let destination: URL
    let replacing: Bool

    init(_ destination: URL) {
        self.destination = destination
        self.temporary = destination.deletingLastPathComponent().appendingPathComponent(
            ".soulstack-\(UUID().uuidString).part")
        self.replacing = FileManager.default.fileExists(atPath: destination.path)
    }

    func publish() throws {
        let fm = FileManager.default
        if replacing && fm.fileExists(atPath: destination.path) {
            guard (try destination.resourceValues(forKeys: [.isRegularFileKey])).isRegularFile == true else {
                throw CocoaError(.fileWriteFileExists)
            }
            _ = try fm.replaceItemAt(destination, withItemAt: temporary)
        } else {
            try fm.moveItem(at: temporary, to: destination)
        }
    }
    func discard() { try? FileManager.default.removeItem(at: temporary) }
}

extension Desktop: WKDownloadDelegate {
    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }
    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        download.delegate = self
    }

    func download(
        _ download: WKDownload, willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest, decisionHandler: @escaping (WKDownload.RedirectPolicy) -> Void
    ) {
        decisionHandler(workspace.allowedDownload(request.url) ? .allow : .cancel)
    }
    func download(
        _ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String,
        completionHandler: @escaping (URL?) -> Void
    ) {
        guard workspace.allowedDownload(response.url ?? download.originalRequest?.url) else {
            completionHandler(nil)
            return
        }
        if let http = response as? HTTPURLResponse, !(200..<300).contains(http.statusCode) {
            completionHandler(nil)
            failedTransfer()
            return
        }
        func choose(_ url: URL) {
            let transfer = Transfer(url)
            transfers[ObjectIdentifier(download)] = transfer
            completionHandler(transfer.temporary)
        }
        let leaf = (suggestedFilename as NSString).lastPathComponent
        let name = leaf.isEmpty || leaf.hasPrefix(".") ? "SoulStack 导出" : leaf
        #if DESKTOP_TEST
            choose(workspace.data.appendingPathComponent(name))
        #else
            let panel = NSSavePanel()
            panel.nameFieldStringValue = name
            panel.canCreateDirectories = true
            panel.isExtensionHidden = false
            panel.beginSheetModal(for: window) { result in
                guard result == .OK, let url = panel.url else {
                    completionHandler(nil)
                    return
                }
                choose(url)
            }
        #endif
    }

    func downloadDidFinish(_ download: WKDownload) {
        guard let item = transfers.removeValue(forKey: ObjectIdentifier(download)) else { return }
        do {
            try item.publish()
            #if DESKTOP_TEST
                tester.downloaded.append(item.destination)
            #else
                NSWorkspace.shared.noteFileSystemChanged(item.destination.path)
            #endif
        } catch {
            item.discard()
            failedTransfer()
        }
    }
    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        guard let item = transfers.removeValue(forKey: ObjectIdentifier(download)) else { return }
        item.discard()
        if (error as NSError).code != NSURLErrorCancelled { failedTransfer() }
    }
    private func failedTransfer() {
        #if DESKTOP_TEST
            tester.fail("下载未完成")
        #else
            let alert = NSAlert()
            alert.messageText = "下载未完成"
            alert.informativeText = "请检查文件是否可用以及目标文件夹的写入权限。"
            alert.beginSheetModal(for: window)
        #endif
    }
}
