import SwiftUI
import WebKit
import UIKit

struct SoulStackWebView: UIViewRepresentable {
    let address: WorkspaceAddress
    let onSettings: () -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(address: address, onSettings: onSettings)
    }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .default()
        configuration.allowsInlineMediaPlayback = true
        configuration.mediaTypesRequiringUserActionForPlayback = []
        configuration.userContentController.add(context.coordinator, name: "soulstackSettings")

        let webView = WKWebView(frame: .zero, configuration: configuration)
        webView.navigationDelegate = context.coordinator
        webView.allowsBackForwardNavigationGestures = true
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.scrollView.keyboardDismissMode = .interactive
        webView.load(URLRequest(url: address.url))
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        guard context.coordinator.address.url != address.url else { return }
        context.coordinator.address = address
        webView.load(URLRequest(url: address.url))
    }

    static func dismantleUIView(_ webView: WKWebView, coordinator: Coordinator) {
        webView.navigationDelegate = nil
        webView.configuration.userContentController.removeScriptMessageHandler(forName: "soulstackSettings")
        webView.stopLoading()
    }

    final class Coordinator: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
        var address: WorkspaceAddress
        private let onSettings: () -> Void

        init(address: WorkspaceAddress, onSettings: @escaping () -> Void) {
            self.address = address
            self.onSettings = onSettings
        }

        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
            guard message.name == "soulstackSettings", message.frameInfo.isMainFrame,
                  let sender = message.frameInfo.request.url, address.contains(sender) else { return }
            onSettings()
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            if (error as NSError).code != NSURLErrorCancelled { onSettings() }
        }

        func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            guard let target = navigationAction.request.url else {
                decisionHandler(.cancel)
                return
            }
            // webView.url is nil on first load. Compare against the saved origin
            // so the initial request and its pairing query stay inside the app.
            if address.contains(target) {
                if navigationAction.targetFrame == nil && navigationAction.navigationType == .linkActivated {
                    decisionHandler(.cancel)
                    webView.load(navigationAction.request)
                    return
                }
                decisionHandler(.allow)
                return
            }
            decisionHandler(.cancel)
            if navigationAction.navigationType == .linkActivated,
               navigationAction.sourceFrame.isMainFrame,
               address.mayOpenInBrowser(target) {
                UIApplication.shared.open(target)
            }
        }
    }
}
