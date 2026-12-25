import Foundation

// MARK: - Models

enum QuickFocusMode: String, Decodable {
    case relaxed, strict
}

struct QuickSummary: Decodable {
    struct DayInfo: Decodable {
        let date: String
        let isWorkday: Bool
        let badge: String?
        let name: String?
    }
    struct TaskItem: Decodable {
        let id: String
        let title: String
        let status: String
        let priority: String?
        let planDate: String?
        let dueDate: String?
        let version: Int
        let projectTitle: String?
    }
    struct FocusItem: Decodable {
        let id: String
        let mode: String
        let focusMode: QuickFocusMode?
        let phase: String
        let status: String
        let label: String
        let phaseEndsAt: String?
        let elapsedSeconds: Int
        let focusMinutes: Int
    }
    let today: String
    let dayInfo: DayInfo?
    let todayTasks: [TaskItem]
    let todayCount: Int
    let pendingApprovals: Int
    let dueCards: Int
    let focus: FocusItem?
}

struct ChatReply: Decodable {
    let status: String
    let id: String?
    let threadId: String?
    let summary: String?
    let error: String?
}

private struct ErrorBody: Decodable {
    let error: String?
}

// Submission can finish after a new draft is started or the panel is reopened.
struct QuickDraft: Equatable {
    let text: String
    let mode: Int
    let plan: Int
    let revision: Int

    static func planDate(_ segment: Int, now: Date = Date()) -> String? {
        guard segment == 0 || segment == 1 else { return nil }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Asia/Shanghai")!
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.calendar = calendar
        formatter.timeZone = calendar.timeZone
        formatter.dateFormat = "yyyy-MM-dd"
        return calendar.date(byAdding: .day, value: segment, to: now).map(formatter.string(from:))
    }
}

private struct QuickError: LocalizedError {
    let message: String
    var errorDescription: String? { message }
    init(_ message: String) { self.message = message }
}

private final class NoRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

// Keep quick capture on the local service even if the Mac uses a system proxy.
final class LocalClient {
    let baseURL: String
    private let session: URLSession

    init() {
        let raw = ProcessInfo.processInfo.environment["SOUL_STACK_URL"] ?? "http://127.0.0.1:4761"
        self.baseURL = raw.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        let cfg = URLSessionConfiguration.ephemeral
        cfg.connectionProxyDictionary = [:]
        cfg.timeoutIntervalForRequest = 8
        // High-effort model calls may take up to three minutes.
        cfg.timeoutIntervalForResource = 240
        self.session = URLSession(configuration: cfg, delegate: NoRedirects(), delegateQueue: nil)
    }

    deinit { session.invalidateAndCancel() }

    func localURL(_ path: String) -> URL? {
        guard baseURL.range(of: #"^http://(127\.0\.0\.1|localhost):[0-9]{1,5}$"#, options: .regularExpression) != nil,
              let url = URL(string: baseURL + path), let port = url.port, (1...65535).contains(port)
        else { return nil }
        return url
    }

    private func request(_ path: String, body: [String: Any]? = nil, timeout: TimeInterval = 8) async throws -> Data {
        guard let url = localURL(path) else { throw QuickError("请检查本机服务地址") }
        var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: timeout)
        req.setValue(baseURL, forHTTPHeaderField: "Origin")
        req.setValue("local", forHTTPHeaderField: "X-Soul-Stack")
        if let body {
            req.httpMethod = "POST"
            req.httpBody = try JSONSerialization.data(withJSONObject: body)
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: req)
        } catch {
            throw QuickError(body == nil ? "无法连接本机服务" : "未收到完整结果，请先检查记录再重试")
        }
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
            let message = (try? JSONDecoder().decode(ErrorBody.self, from: data))?.error
            throw QuickError(message ?? "请求失败，请检查本机服务")
        }
        return data
    }

    func fetchSummary() async -> QuickSummary? {
        guard let data = try? await request("/api/quick/summary") else { return nil }
        return try? JSONDecoder().decode(QuickSummary.self, from: data)
    }

    func createTask(title: String, planDate: String?, requestId: UUID = UUID()) async -> Result<String, Error> {
        var changes: [String: Any] = ["title": title]
        if let planDate { changes["planDate"] = planDate }
        do {
            _ = try await request("/api/records", body: ["kind": "task", "op": "create", "changes": changes, "requestId": requestId.uuidString])
            return .success("已保存待办：\(title)")
        } catch { return .failure(error) }
    }

    func appendPrivateNote(_ id: UUID, text: String) async -> Result<UUID, Error> {
        struct Note: Decodable {
            let id: UUID
            let version: Int
            let epoch: UUID
            let agentAllowed: Bool
            let path: String
            let deletedAt: String?
            let markdown: String
        }
        struct Saved: Decodable { let note: Note }
        do {
            let raw = try await request("/api/notes/" + id.uuidString.lowercased())
            let old = try JSONDecoder().decode(Note.self, from: raw)
            guard old.id == id, old.path.hasPrefix("速记/"), old.deletedAt == nil, !old.agentAllowed else {
                throw QuickError("上条速记已移动、删除或改变权限，请取消续写并新建")
            }
            // Do not duplicate the last paragraph after a lost response.
            if old.markdown == text || old.markdown.hasSuffix("\n\n" + text) { return .success(id) }
            let data = try await request("/api/notes", body: [
                "op": "update", "id": id.uuidString.lowercased(), "version": old.version,
                "epoch": old.epoch.uuidString.lowercased(), "markdown": old.markdown + "\n\n" + text,
            ])
            let saved = try JSONDecoder().decode(Saved.self, from: data)
            guard saved.note.id == id, !saved.note.agentAllowed else {
                throw QuickError("请在笔记库核对上条速记的保存结果")
            }
            return .success(id)
        } catch { return .failure(error) }
    }

    func createNote(text: String, requestId: UUID = UUID()) async -> Result<UUID, Error> {
        struct Saved: Decodable {
            struct Note: Decodable { let id: UUID; let agentAllowed: Bool }
            let note: Note
        }
        let clock = DateFormatter()
        clock.locale = Locale(identifier: "en_US_POSIX")
        clock.timeZone = TimeZone(identifier: "Asia/Shanghai")
        clock.dateFormat = "yyyy-MM-dd HH.mm.ss"
        do {
            let data = try await request("/api/notes", body: [
                "op": "clip", "id": requestId.uuidString.lowercased(),
                "path": "速记/" + clock.string(from: Date()), "markdown": text,
            ])
            let saved = try JSONDecoder().decode(Saved.self, from: data)
            guard saved.note.id == requestId, !saved.note.agentAllowed else {
                throw QuickError("请在笔记库核对这条速记的保存结果")
            }
            return .success(saved.note.id)
        } catch { return .failure(error) }
    }

    func completeTask(_ task: QuickSummary.TaskItem) async -> Result<Void, Error> {
        do {
            _ = try await request("/api/records", body: [
                "kind": "task", "op": "complete", "id": task.id, "version": task.version, "changes": [:],
            ])
            return .success(())
        } catch { return .failure(error) }
    }

    func sendChat(text: String) async -> Result<ChatReply, Error> {
        do {
            let data = try await request("/api/chat", body: ["text": text], timeout: 225)
            let reply = try JSONDecoder().decode(ChatReply.self, from: data)
            if let error = reply.error, !error.isEmpty { throw QuickError(error) }
            guard reply.status == "ready" else { throw QuickError("AI 未完成回复，请在对话中查看详情") }
            return .success(reply)
        } catch { return .failure(error) }
    }

    func startQuickPomodoro(focusMode: QuickFocusMode = .relaxed) async -> Result<Void, Error> {
        do {
            _ = try await request("/api/focus/start", body: [
                "mode": "pomodoro", "focusMode": focusMode.rawValue, "focusMinutes": 25, "label": "快速专注",
            ])
            return .success(())
        } catch { return .failure(error) }
    }
}
