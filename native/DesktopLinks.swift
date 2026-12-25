import AppKit

// Deep links are page selections only. Never interpret a URL as a command,
// a script, an arbitrary web address, or a path on disk.
enum DesktopLinks {
    static let identifier = "local.soulstack.desktop"
    static let pages: Set<String> = [
        "today", "tasks", "projects", "calendar", "chat", "learning", "people", "notes",
        "voice", "meetings", "automations", "notifications", "memory", "modules", "history",
        "models", "tools", "workspaces", "trash", "birthdays", "review", "focus", "media-downloads",
        "video-encoder",
    ]

    static func valid(_ route: String) -> Bool {
        if pages.contains(route) || ["chat/pending", "chat/compose", "learning/review", "tasks/calendar"].contains(route) {
            return true
        }
        let parts = route.split(separator: "/", omittingEmptySubsequences: false).map(String.init)
        if (parts.count == 2 && parts.first == "calendar") ||
            (parts.count == 3 && parts[0] == "tasks" && parts[1] == "calendar") {
            guard let day = parts.last, day.range(of: #"^[0-9]{4}-[0-9]{2}-[0-9]{2}$"#, options: .regularExpression) != nil
            else { return false }
            let formatter = DateFormatter()
            formatter.locale = Locale(identifier: "en_US_POSIX")
            formatter.dateFormat = "yyyy-MM-dd"
            guard let date = formatter.date(from: day) else { return false }
            return formatter.string(from: date) == day
        }
        guard parts.count == 2,
            ["task", "project", "notes", "people", "learning", "meetings", "automations", "chat"].contains(parts[0])
        else { return false }
        return UUID(uuidString: parts[1]) != nil
    }

    static func route(_ url: URL) -> String? {
        guard let c = URLComponents(url: url, resolvingAgainstBaseURL: false),
            c.scheme?.lowercased() == "soulstack", c.host == "open", c.user == nil, c.password == nil,
            c.port == nil, c.query == nil, c.fragment == nil, c.percentEncodedPath.hasPrefix("/")
        else { return nil }
        let path = String(c.percentEncodedPath.dropFirst())
        return valid(path) ? path : nil
    }

    static func link(_ url: URL) -> URL? {
        guard url.scheme == "http", ["127.0.0.1", "localhost"].contains(url.host ?? ""),
            url.port == 4761, url.path == "/", url.user == nil, url.password == nil,
            url.query == nil
        else { return nil }
        let page = url.fragment ?? "today"
        return valid(page) ? URL(string: "soulstack://open/" + page) : nil
    }

    @MainActor static func open(_ url: URL, completion: @escaping () -> Void = {}) {
        let workspace = NSWorkspace.shared
        let config = NSWorkspace.OpenConfiguration()
        config.activates = true
        func browser() { workspace.open(url, configuration: config) { _, _ in completion() } }
        let home = FileManager.default.homeDirectoryForCurrentUser
        let paths = [
            URL(fileURLWithPath: "/Applications/SoulStack.app"),
            home.appendingPathComponent("Applications/SoulStack.app"),
        ]
        guard let app = paths.first(where: { Bundle(url: $0)?.bundleIdentifier == identifier }),
            let link = link(url)
        else {
            browser()
            return
        }
        workspace.open([link], withApplicationAt: app, configuration: config) { running, error in
            let fallback = running == nil || error != nil
            Task { @MainActor in
                if fallback { browser() } else { completion() }
            }
        }
    }
}
