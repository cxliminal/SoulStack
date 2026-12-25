import Foundation

@main
struct MenuClientChecks {
    static func main() async throws {
        // Los Angeles springs forward during this interval. Shanghai does not.
        let beforeDST = ISO8601DateFormatter().date(from: "2026-03-07T16:15:00Z")!
        precondition(QuickDraft.planDate(0, now: beforeDST) == "2026-03-08")
        precondition(QuickDraft.planDate(1, now: beforeDST) == "2026-03-09")
        precondition(QuickDraft.planDate(2, now: beforeDST) == nil)
        let draft = QuickDraft(text: " 先记录 ", mode: 0, plan: 1, revision: 1)
        precondition(draft != QuickDraft(text: "下一项", mode: 0, plan: 1, revision: 1))
        precondition(draft != QuickDraft(text: draft.text, mode: 1, plan: 1, revision: 1))
        precondition(draft != QuickDraft(text: draft.text, mode: 0, plan: 0, revision: 1))
        precondition(draft != QuickDraft(text: draft.text, mode: 0, plan: 1, revision: 2))
        let client = LocalClient()
        guard let before = await client.fetchSummary() else { fatalError("快照不可用") }
        precondition(before.todayCount == 0)
        let noteID = UUID()
        for _ in 0..<2 {
            let saved = try await client.createNote(text: "记下思路\n[[研发/回顾]] #随记", requestId: noteID).get()
            precondition(saved == noteID)
        }
        for _ in 0..<2 {
            let appended = try await client.appendPrivateNote(noteID, text: "续写第二段").get()
            precondition(appended == noteID)
        }
        guard case .failure = await client.appendPrivateNote(UUID(), text: "失效速记") else {
            fatalError("不得把失效速记悄悄改存另一篇")
        }
        let requestId = UUID()
        for _ in 0..<2 {
            _ = try await client.createTask(title: "本机待办", planDate: before.today, requestId: requestId).get()
        }
        guard let active = await client.fetchSummary(), let task = active.todayTasks.first else {
            fatalError("缺少今日任务")
        }
        precondition(active.todayCount == 1 && task.title == "本机待办")
        try await client.completeTask(task).get()
        guard case .failure(let stale) = await client.completeTask(task) else { fatalError("重复完成") }
        precondition(stale.localizedDescription.contains("变化"), stale.localizedDescription)
        let reply = try await client.sendChat(text: "了解一下最近的学习进度").get()
        precondition(reply.summary == "为你查好了" && reply.threadId != nil)
        guard case .failure(let model) = await client.sendChat(text: "请归纳一下接下来的研究方向") else {
            fatalError("失败回复不应清空输入")
        }
        precondition(model.localizedDescription == "模型暂时不可用", model.localizedDescription)
        try await client.startQuickPomodoro().get()
        guard case .failure(let focus) = await client.startQuickPomodoro(focusMode: .strict) else { fatalError("重复启动") }
        precondition(focus.localizedDescription.contains("已有"), focus.localizedDescription)
        let after = await client.fetchSummary()
        precondition(after?.focus?.status == "running" && after?.todayCount == 0)
        precondition(after?.focus?.focusMode == .relaxed && after?.focus?.mode == "pomodoro")
        precondition(after?.focus?.focusMinutes == 25 && after?.focus?.label == "快速专注")
        print("PASS")
    }
}
