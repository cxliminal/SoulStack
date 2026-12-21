import Foundation

// The desktop and the local web app deliberately use one origin and one data
// directory. A redirect or any other HTTP service must not become the app.
struct Workspace {
    let origin: URL
    let data: URL
    let runtime: URL
    let mayStart: Bool
    let useAgent: Bool

    init() {
        let home = FileManager.default.homeDirectoryForCurrentUser
        runtime = Bundle.main.resourceURL!.appendingPathComponent("runtime", isDirectory: true)
        #if DESKTOP_TEST
            let env = ProcessInfo.processInfo.environment
            guard let port = Int(env["DESKTOP_TEST_PORT"] ?? ""), (1024...65535).contains(port),
                port != 4761, let base = env["DESKTOP_TEST_HOME"], base.hasPrefix("/"),
                base.hasSuffix("/desktop-fixture"), base != home.path
            else {
                fatalError("Desktop tests require a private fixture")
            }
            origin = URL(string: "http://127.0.0.1:\(port)/")!
            data = URL(fileURLWithPath: base, isDirectory: true)
            mayStart = env["DESKTOP_TEST_COLD"] == "1"
            useAgent = false
        #else
            origin = URL(string: "http://127.0.0.1:4761/")!
            data = home.appendingPathComponent(".local/share/soulstack", isDirectory: true)
            mayStart = true
            useAgent = true
        #endif
    }

    func local(_ url: URL?) -> Bool {
        guard let url else { return false }
        return url.scheme == origin.scheme && url.host == origin.host && url.port == origin.port && url.user == nil
            && url.password == nil
    }

    func isWorkspace(_ url: URL?) -> Bool {
        local(url) && url?.path == "/" && url?.query == nil
    }

    func allowedDownload(_ url: URL?) -> Bool {
        guard let url else { return false }
        if url.scheme == "blob" { return url.absoluteString.hasPrefix("blob:" + origin.absoluteString) }
        return local(url) && url.path.hasPrefix("/api/")
    }
}

private final class NoRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession, task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}

enum ServiceState { case ready, offline, waiting, incompatible }

@MainActor
final class LocalService {
    let workspace = Workspace()
    private var process: Process?
    private let session: URLSession = {
        let settings = URLSessionConfiguration.ephemeral
        settings.timeoutIntervalForRequest = 1.6
        settings.timeoutIntervalForResource = 3
        settings.requestCachePolicy = .reloadIgnoringLocalCacheData
        settings.connectionProxyDictionary = [:]
        return URLSession(configuration: settings, delegate: NoRedirects(), delegateQueue: nil)
    }()

    func probe() async -> ServiceState {
        let url = workspace.origin.appendingPathComponent("api/desktop/health")
        do {
            let (bytes, response) = try await session.data(from: url)
            guard let http = response as? HTTPURLResponse, response.url == url else { return .incompatible }
            if http.statusCode == 503 { return .waiting }
            guard http.statusCode == 200, bytes.count < 1024,
                let json = try? JSONSerialization.jsonObject(with: bytes) as? [String: Any],
                json["service"] as? String == "soulstack", json["desktop"] as? Int == 1
            else {
                return .incompatible
            }
            return .ready
        } catch let error as URLError where error.code == .cannotConnectToHost {
            return .offline
        } catch { return .waiting }
    }

    // kickstart does not kill or replace the user's running LaunchAgent.
    private func wakeAgent() async -> Bool {
        guard workspace.useAgent else { return false }
        let command = Process()
        command.executableURL = URL(fileURLWithPath: "/bin/launchctl")
        command.arguments = ["kickstart", "gui/\(getuid())/local.soulstack.web"]
        command.standardInput = FileHandle.nullDevice
        command.standardOutput = FileHandle.nullDevice
        command.standardError = FileHandle.nullDevice
        return await withCheckedContinuation { done in
            command.terminationHandler = { finished in done.resume(returning: finished.terminationStatus == 0) }
            do { try command.run() } catch { done.resume(returning: false) }
        }
    }

    var logs: URL { workspace.data.appendingPathComponent("logs", isDirectory: true) }
    var ownsService: Bool { process?.isRunning == true }

    private func startBundled() throws {
        guard workspace.mayStart && !ownsService else { return }
        let fm = FileManager.default
        try fm.createDirectory(at: logs, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let log = logs.appendingPathComponent("desktop.log")
        // Do not follow stale links or truncate an existing file.
        let descriptor = Darwin.open(log.path, O_WRONLY | O_APPEND | O_CREAT | O_NOFOLLOW, 0o600)
        guard descriptor >= 0 else { throw CocoaError(.fileWriteNoPermission) }
        let output = FileHandle(fileDescriptor: descriptor, closeOnDealloc: true)
        let task = Process()
        task.executableURL = URL(fileURLWithPath: "/bin/bash")
        task.currentDirectoryURL = workspace.runtime
        task.arguments = ["scripts/desktop-start.sh"]
        var env = [
            "HOME": fm.homeDirectoryForCurrentUser.path,
            "USER": NSUserName(),
            "LOGNAME": NSUserName(),
            "SOUL_HOME": workspace.data.path,
            "PATH": "/usr/bin:/bin:/usr/sbin:/sbin",
            "LANG": "en_US.UTF-8",
            "TMPDIR": fm.temporaryDirectory.path,
        ]
        #if DESKTOP_TEST
            env["SOULSTACK_DEFAULT_WORKSPACE_DIR"] = ""
            env["SOULSTACK_MEETING_AUDIO_DIR"] = workspace.data.appendingPathComponent("audio").path
            env["DESKTOP_TEST_PORT"] = String(workspace.origin.port!)
        #endif
        task.environment = env
        task.standardInput = FileHandle.nullDevice
        task.standardOutput = output
        task.standardError = output
        try task.run()
        process = task
    }

    func connect() async -> String? {
        let deadline = Date().addingTimeInterval(36)
        var agentDeadline: Date?
        var attemptedStart = false
        while !Task.isCancelled && Date() < deadline {
            let state = await probe()
            if Task.isCancelled { return nil }
            switch state {
            case .ready: return nil
            case .incompatible:
                return "本机端口 \(workspace.origin.port!) 正在运行其他服务或旧版 SoulStack。请检查服务版本后重试。"
            case .offline:
                if workspace.mayStart && !attemptedStart {
                    if agentDeadline == nil {
                        let requested = await wakeAgent()
                        agentDeadline = Date().addingTimeInterval(requested ? 6 : 0)
                    }
                    if let limit = agentDeadline, Date() >= limit, !Task.isCancelled {
                        attemptedStart = true
                        do { try startBundled() } catch { return "内置服务无法启动。请检查应用完整性和本机数据目录的读写权限。" }
                    }
                } else if attemptedStart && !ownsService {
                    return "本机服务未能启动。请检查日志后重试，现有数据库将保留。"
                }
            case .waiting: break
            }
            try? await Task.sleep(nanoseconds: 260_000_000)
        }
        return "暂时无法连接本机服务。若正在还原备份，请稍后重试。"
    }

    func stopOwned() async {
        guard let task = process, task.isRunning else { return }
        task.terminate()
        for _ in 0..<80 where task.isRunning { try? await Task.sleep(nanoseconds: 100_000_000) }
    }
}
