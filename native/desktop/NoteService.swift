import AppKit
import WebKit

extension Desktop {
    // Only the pasteboard supplied by Services, or an explicit File menu
    // command, can start a capture. No page fetch or browser history access.
    @objc func pasteNote() {
        var error: NSString?
        captureNote(.general, userData: nil, error: &error)
        if let error {
            let alert = NSAlert()
            alert.messageText = error as String
            alert.beginSheetModal(for: window)
        }
    }

    @objc func captureNote(
        _ pasteboard: NSPasteboard, userData: String?, error: AutoreleasingUnsafeMutablePointer<NSString?>
    ) {
        let plain = pasteboard.string(forType: .string) ?? ""
        let name = pasteboard.string(forType: NSPasteboard.PasteboardType("public.url-name")) ?? ""
        let raw = pasteboard.string(forType: .URL) ?? ""
        let source = ["http", "https"].contains(URL(string: raw)?.scheme?.lowercased() ?? "") ? raw : ""
        guard !plain.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !source.isEmpty else {
            error.pointee = "请先选中或复制一段文字或网页链接。"
            return
        }
        guard plain.utf8.count < 1_000_000, source.utf8.count < 8192, window.attachedSheet == nil else {
            error.pointee = "请缩短选文或先关闭当前面板。"
            return
        }
        showWindow()
        let alert = NSAlert()
        alert.messageText = "保存为私密摘录"
        alert.informativeText = "可在保存前修改原文和出处。仅保存下面的内容，不访问网页。"
        let panel = NSStackView()
        panel.orientation = .vertical
        panel.spacing = 10
        let title = NSTextField(string: String(name.prefix(120)))
        title.placeholderString = "网页标题（可选）"
        let url = NSTextField(string: source)
        url.placeholderString = "来源链接（可选）"
        let scroll = NSTextView.scrollableTextView()
        let text = scroll.documentView as! NSTextView
        text.isRichText = false
        text.string = plain == source ? "" : plain
        text.font = .systemFont(ofSize: 14)
        scroll.hasVerticalScroller = true
        scroll.borderType = .bezelBorder
        for item in [title, url, scroll] as [NSView] {
            panel.addArrangedSubview(item)
            item.widthAnchor.constraint(equalToConstant: 410).isActive = true
        }
        scroll.heightAnchor.constraint(equalToConstant: 170).isActive = true
        panel.frame.size = panel.fittingSize
        alert.accessoryView = panel
        alert.addButton(withTitle: "保存到笔记")
        alert.addButton(withTitle: "取消")
        let id = UUID().uuidString.lowercased()
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "yyyy-MM-dd"
        let date = formatter.string(from: Date())
        func display() {
            alert.beginSheetModal(for: window) { [weak self] response in
                guard response == .alertFirstButtonReturn, let self else { return }
                Task { @MainActor in
                    let content = [title.stringValue, text.string, url.stringValue].map {
                        $0.trimmingCharacters(in: .whitespacesAndNewlines)
                    }.filter { !$0.isEmpty }.joined(separator: "\n\n")
                    guard !content.isEmpty, self.loaded, self.workspace.isWorkspace(self.web.url) else {
                        alert.informativeText = content.isEmpty ? "请先填写内容。" : "工作区正在连接，内容已保留，请稍后重试。"
                        display()
                        return
                    }
                    let body: [String: String] = ["op": "clip", "id": id, "path": "摘录/" + date,
                        "markdown": content + "\n\n摘录日期 " + date]
                    do {
                        let script = """
                            const r=await fetch('/api/notes',{method:'POST',
                              headers:{'X-Soul-Stack':'local','Content-Type':'application/json'},
                              body:JSON.stringify(body)})
                            if (!r.ok) throw Error('保存失败')
                            return (await r.json()).note.id
                            """
                        let result = try await self.web.callAsyncJavaScript(
                            script, arguments: ["body": body], in: nil, contentWorld: .page)
                        if (result as? String) == id {
                            self.command("route", route: "notes/" + id)
                        }
                    } catch {
                        alert.informativeText = "摘录未能确认保存。内容已保留，请核对连接后重试。"
                        display()
                    }
                }
            }
        }
        display()
    }
}
