import Foundation

/// Keep the configured origin separate from the web view's current route.
/// The page strips its pairing query and navigates using URL fragments.
struct WorkspaceAddress {
    let url: URL

    init?(_ value: String) {
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let target = URL(string: trimmed),
              Self.isWebAddress(target) else { return nil }
        url = target
    }

    private static func isWebAddress(_ url: URL) -> Bool {
        guard let scheme = url.scheme?.lowercased(),
              ["http", "https"].contains(scheme),
              let host = url.host, !host.isEmpty,
              url.user == nil, url.password == nil else { return false }
        if let port = url.port, !(1...65535).contains(port) { return false }
        return true
    }

    private static func port(_ value: URL) -> Int {
        value.port ?? (value.scheme?.lowercased() == "https" ? 443 : 80)
    }

    func contains(_ target: URL) -> Bool {
        Self.isWebAddress(target) &&
            target.scheme?.lowercased() == url.scheme?.lowercased() &&
            target.host?.lowercased() == url.host?.lowercased() &&
            Self.port(target) == Self.port(url)
    }

    func mayOpenInBrowser(_ target: URL) -> Bool {
        guard Self.isWebAddress(target), !contains(target),
              let parts = URLComponents(url: target, resolvingAgainstBaseURL: false) else { return false }
        return !(parts.queryItems ?? []).contains { $0.name.lowercased() == "mobiletoken" }
    }
}
