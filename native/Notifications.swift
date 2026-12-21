import AppKit
import Darwin
import UserNotifications

private struct Input: Decodable {
    let action: String
    let title, body, id, url, scenario: String?
}

private struct Reply: Encodable {
    let status: String
    let detail: String
    let delivered: Bool

    init(_ status: String, _ detail: String, delivered: Bool = false) {
        self.status = status
        self.detail = detail
        self.delivered = delivered
    }
}

private let defaultAppURL = URL(string: "http://127.0.0.1:4761/")!

private func safeLocalURL(_ raw: String?) -> URL? {
    guard let raw = raw?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty,
          let url = URL(string: raw),
          let scheme = url.scheme?.lowercased(), scheme == "http",
          let host = url.host?.lowercased(), host == "127.0.0.1" || host == "localhost"
    else { return nil }
    return url
}

private func hasCommandInput() -> Bool {
    var st = stat()
    guard fstat(STDIN_FILENO, &st) == 0 else { return false }
    let kind = st.st_mode & S_IFMT
    if kind == S_IFREG { return st.st_size > 0 }
    return kind == S_IFIFO
}

@main
private final class Agent: NSObject, NSApplicationDelegate, UNUserNotificationCenterDelegate {
    private var handledNotification = false

    static func main() {
        let app = NSApplication.shared
        let agent = Agent()
        app.delegate = agent
        withExtendedLifetime(agent) { app.run() }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        // Must assign delegate synchronously before returning so cold-launched notification clicks are delivered.
        UNUserNotificationCenter.current().delegate = self

        if hasCommandInput() {
            Task { @MainActor in
                guard let input = try? JSONDecoder().decode(Input.self, from: FileHandle.standardInput.readDataToEndOfFile())
                else { NSApp.terminate(nil); return }
                let result = await perform(input)
                if let data = try? JSONEncoder().encode(result) {
                    FileHandle.standardOutput.write(data)
                }
                NSApp.terminate(nil)
            }
            return
        }

        // Launched by macOS Notification Center click (or directly without stdin).
        // Wait briefly for didReceive; if none arrives, open the main Soul Stack page and exit.
        Task { @MainActor in
            try? await Task.sleep(nanoseconds: 2_500_000_000)
            guard !self.handledNotification else { return }
            self.openAndExit(defaultAppURL, completion: nil)
        }
    }

    // If macOS treats the helper as foreground, presentation still requires this delegate.
    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter, willPresent notification: UNNotification
    ) async -> UNNotificationPresentationOptions {
        [.list, .banner, .sound]
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        let actionId = response.actionIdentifier
        let targetRaw = response.notification.request.content.userInfo["url"] as? String
        Task { @MainActor in
            self.handledNotification = true
            if actionId == UNNotificationDismissActionIdentifier {
                completionHandler()
                NSApp.terminate(nil)
                return
            }
            let target = safeLocalURL(targetRaw) ?? defaultAppURL
            self.openAndExit(target, completion: completionHandler)
        }
    }

    @MainActor private func openAndExit(_ url: URL, completion: (() -> Void)?) {
        DesktopLinks.open(url) {
            DispatchQueue.main.async {
                completion?()
                NSApp.terminate(nil)
            }
        }
    }

    @MainActor private func perform(_ input: Input) async -> Reply {
        let center = UNUserNotificationCenter.current()
        center.delegate = self
        var settings = await center.notificationSettings()
        if input.action == "request" && settings.authorizationStatus == .notDetermined {
            do {
                _ = try await center.requestAuthorization(options: [.alert, .sound])
                settings = await center.notificationSettings()
            } catch {
                return Reply("unavailable", "无法申请 macOS 通知权限，请检查系统设置。")
            }
        }
        switch settings.authorizationStatus {
        case .notDetermined:
            return Reply("unknown", "尚未授权 Soul Stack 发送系统通知。")
        case .denied:
            return Reply("denied", "请在「系统设置 → 通知 → Soul Stack」中允许通知。")
        case .authorized, .provisional:
            guard settings.notificationCenterSetting == .enabled else {
                return Reply("denied", "请在「系统设置 → 通知 → Soul Stack」中开启通知中心显示。")
            }
        @unknown default:
            return Reply("unavailable", "无法识别 macOS 通知状态。")
        }
        guard input.action == "notify", let id = input.id, let title = input.title, let body = input.body else {
            let alerts = settings.alertSetting == .enabled && settings.alertStyle != .none
            return Reply("granted", alerts ? "已允许 macOS 通知。" : "已允许通知中心显示，横幅可能已关闭。")
        }
        func delivered() async -> Bool {
            await center.deliveredNotifications().contains { $0.request.identifier == id }
        }
        if await delivered() {
            return Reply("granted", "此提醒已在通知中心。", delivered: true)
        }
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        if let scenario = input.scenario, ["task", "focus"].contains(scenario),
           let file = Bundle.main.url(forResource: scenario, withExtension: "wav") {
            content.sound = UNNotificationSound(named: UNNotificationSoundName(rawValue: file.lastPathComponent))
        } else {
            content.sound = .default
        }
        if let target = safeLocalURL(input.url) {
            content.userInfo = ["url": target.absoluteString]
        }
        do {
            try await center.add(UNNotificationRequest(identifier: id, content: content, trigger: nil))
        } catch {
            return Reply("unavailable", "macOS 拒绝接收提醒，请检查通知权限。")
        }
        // Acceptance alone does not prove that the notification reached Notification Center.
        for _ in 0..<16 {
            try? await Task.sleep(nanoseconds: 250_000_000)
            if await delivered() {
                return Reply("granted", "已在 macOS 通知中心核实。", delivered: true)
            }
        }
        return Reply("unavailable", "macOS 已接收请求，未能核实送达。请查看通知中心。")
    }
}
