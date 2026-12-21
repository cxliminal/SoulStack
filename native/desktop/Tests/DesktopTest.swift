#if DESKTOP_TEST
    import AppKit
    import WebKit

    @MainActor
    final class DesktopTest {
        unowned let app: Desktop
        var externalLink: URL?
        var downloaded = [URL]()
        private var started = false
        private var ending = false
        private var reloads = 0
        private var step = "launch"
        private var folder: URL { app.workspace.data }

        init(app: Desktop) { self.app = app }

        func start() {
            // The test build has no handler for real URLs, no user data store,
            // no LaunchAgent, and never opens a URL outside the isolated fixture.
            Task {
                try? await Task.sleep(nanoseconds: 95_000_000_000)
                fail("timeout")
            }
        }
        func didLoad() {
            if started {
                reloads += 1
                return
            }
            started = true
            Task {
                do {
                    try await check()
                    await finish(nil)
                } catch { await finish(String(describing: error)) }
            }
        }
        func fail(_ text: String) { Task { await finish(text) } }
        private func finish(_ error: String?) async {
            if ending { return }
            ending = true
            if let error {
                note("FAILED \(step): \(error)")
                if let details = try? await execute(
                    "return [location.hash,document.visibilityState,document.querySelector('main')?.className,document.body.innerText.slice(0,320),...desktopErrors]"
                ) {
                    note(String(describing: details))
                }
                try? await snapshot("error")
            } else {
                note("PASS: desktop workspace, menus, shortcuts, exports, routing and data persistence")
            }
            await app.service.stopOwned()
            exit(error == nil ? 0 : 1)
        }
        private func note(_ text: String) {
            FileHandle.standardError.write(Data(("desktop: " + text + "\n").utf8))
            step = text
        }
        struct Failure: Error { let description: String }
        private func require(_ flag: Bool, _ text: String) throws {
            if !flag { throw Failure(description: text) }
        }
        private func execute(_ script: String) async throws -> Any? {
            try await app.web.callAsyncJavaScript(script, arguments: [:], in: nil, contentWorld: .page)
        }
        private func until(_ expr: String) async throws {
            for _ in 0..<100 {
                if try await execute("return !!(\(expr))") as? Bool == true { return }
                try await Task.sleep(nanoseconds: 75_000_000)
            }
            throw Failure(description: expr)
        }
        private func key(_ code: String) throws {
            let bar = NSApp.mainMenu!
            let items = bar.items.flatMap { $0.submenu?.items ?? [] }
            let item = items.first { $0.keyEquivalent == code && $0.keyEquivalentModifierMask == .command }
            guard let item, let selector = item.action,
                NSApp.sendAction(selector, to: item.target, from: item)
            else {
                throw Failure(description: "⌘" + code)
            }
        }
        private func snapshot(_ name: String) async throws {
            guard !app.web.isHidden else { return }
            let config = WKSnapshotConfiguration()
            config.snapshotWidth = 800
            let image = try await app.web.takeSnapshot(configuration: config)
            guard let tiff = image.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff),
                let bytes = rep.representation(using: .png, properties: [:])
            else { return }
            try bytes.write(to: folder.appendingPathComponent(name + ".png"))
        }
        // Deliver a precise scroll directly to the isolated web view. No events
        // are posted to the user's desktop or to another application.
        private func wheel(_ phase: CGScrollPhase, _ x: Int32, _ y: Int32 = 0) throws {
            guard let cg = CGEvent(
                scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 2,
                wheel1: y, wheel2: x, wheel3: 0)
            else { throw Failure(description: "trackpad event") }
            cg.setIntegerValueField(.scrollWheelEventIsContinuous, value: 1)
            cg.setIntegerValueField(.scrollWheelEventScrollPhase, value: Int64(phase.rawValue))
            cg.location = CGPoint(
                x: app.web.bounds.midX, y: NSScreen.screens[0].frame.height - app.web.bounds.midY)
            guard let event = NSEvent(cgEvent: cg) else { throw Failure(description: "scroll wheel") }
            app.web.scrollWheel(with: event)
        }

        private func checkHistorySwipe() async throws {
            note("horizontal navigation keeps the live scene after resizing")
            try require(!app.web.allowsBackForwardNavigationGestures, "WebKit can cover the scene with an empty preview")
            try await until("getComputedStyle(document.documentElement).overscrollBehaviorX === 'none'")
            guard NSEvent.isSwipeTrackingFromScrollEventsEnabled else { return }
            let preview = "document.documentElement.dataset.historySwipe"
            try wheel(.began, 18)
            try wheel(.changed, 140)
            try await until("\(preview) === 'back'")
            try await until(
                """
                location.hash === '#today' && window.scrollX === 0 &&
                document.querySelector('.living-scene').getBoundingClientRect().width >= innerWidth
                """)
            try await snapshot("desktop-swiping")
            try wheel(.cancelled, 0)
            try await until("!\(preview) && location.hash === '#today'")
            // A predominantly vertical scroll followed by a horizontal delta,
            // or a swipe pulled back to its starting point, must stay put.
            try wheel(.began, 4, -33)
            try wheel(.changed, 140)
            try wheel(.ended, 0)
            try wheel(.began, 140)
            try wheel(.changed, -134)
            try wheel(.ended, 0)
            try await Task.sleep(nanoseconds: 180_000_000)
            try await until("!\(preview) && location.hash === '#today'")
            try wheel(.began, 18)
            try wheel(.changed, 140)
            try wheel(.ended, 0)
            try await until("document.querySelector('main.page-tasks') && !\(preview)")
            // A horizontal pane owns the same gesture, even at its boundary.
            _ = try await execute(
                """
                const pane = document.createElement('div')
                pane.id = 'swipe-test'
                pane.style.cssText = 'position:fixed;inset:0;overflow-x:auto;z-index:999'
                pane.innerHTML = '<div style="width:300%;height:100%"></div>'
                document.body.append(pane)
                await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
                """)
            // Wait for the new scroll region to reach WebKit's scrolling
            // thread and the previous synthetic gesture to finish latching.
            try await until("document.elementFromPoint(innerWidth/2,innerHeight/2)?.closest('#swipe-test')?.scrollWidth > innerWidth")
            try await Task.sleep(nanoseconds: 480_000_000)
            try wheel(.began, -18)
            try wheel(.changed, -140)
            try await until("document.querySelector('#swipe-test').scrollLeft > 0")
            try wheel(.ended, 0)
            try await Task.sleep(nanoseconds: 180_000_000)
            try await until("location.hash === '#tasks' && !\(preview)")
            _ = try await execute("document.querySelector('#swipe-test').remove()")
            try wheel(.began, -18)
            try wheel(.changed, -140)
            try wheel(.ended, 0)
            try await until("document.querySelector('.home-compose') && !\(preview)")
        }

        private func check() async throws {
            note("local service and deep links")
            let root = app.workspace
            try require(
                root.origin.port != 4761 && !root.useAgent && !root.local(URL(string: "http://localhost:4761/")),
                "origin")
            try require(root.mayStart == app.service.ownsService, "server ownership")
            try require(!root.allowedDownload(URL(string: "blob:http://127.0.0.1:4761/file")), "foreign blob")
            try require(
                DesktopLinks.link(URL(string: "http://127.0.0.1:4761/#notes")!)?.absoluteString
                    == "soulstack://open/notes", "menu")
            try require(DesktopLinks.route(URL(string: "soulstack://open/media-downloads")!) == "media-downloads",
                        "media downloads page")
            for path in [
                "soulstack://open/media-downloads?url=example", "soulstack://open/media-downloads/start",
                "soulstack://open/notes/../tasks", "soulstack://open/https://example.org",
                "soulstack://open/notes?danger=1", "soulstack://foo@open/chat", "soulstack://open/%2ftasks",
                "soulstack://open/tasks/calendar/2025-02-29", "soulstack://open/tasks/calendar/2026-01-01/command",
                "soulstack://open/notes/foo", "soulstack://open/command",
            ] {
                try require(DesktopLinks.route(URL(string: path)!) == nil, path)
            }
            for path in ["calendar", "calendar/2028-02-29", "tasks/calendar", "tasks/calendar/2028-02-29"] {
                try require(DesktopLinks.route(URL(string: "soulstack://open/" + path)!) == path, path)
            }
            let noteURL = "soulstack://open/notes/" + UUID().uuidString
            try require(DesktopLinks.route(URL(string: noteURL)!) != nil, "note route")
            try await until(
                "navigator.userAgent.includes('SoulStackDesktop/') && document.documentElement.dataset.scene==='lake'"
            )
            try await until("document.querySelector('.dock .today.active')")
            note("clock digits and seconds stay sharp during entry")
            try await until("document.querySelector('.clock-face .second-bubble b')")
            // WebKit can keep a blurred compositing layer even when a later
            // WKWebView snapshot looks sharp. Check the entry keyframes too.
            let clockBlur = try await execute(
                """
                    const face = document.querySelector('.clock-face')
                    const filters = [face, ...face.querySelectorAll('*')].map(el => getComputedStyle(el).filter)
                    for (const {effect} of face.getAnimations({subtree:true})) {
                        filters.push(...effect.getKeyframes().map(frame => frame.filter))
                    }
                    return filters.find(value => value?.includes('blur(')) || ''
                """) as? String
            try require(clockBlur == "", "clock filter: " + (clockBlur ?? "unknown"))
            try await Task.sleep(nanoseconds: 1_000_000_000)
            try await snapshot("desktop-today")
            note("Today keeps the composer in view at the minimum window size")
            let initialFrame = app.window.frame
            let minimum = app.window.contentMinSize
            // Resizing invalidates WebKit's cached history preview.
            app.command("route", route: "tasks")
            try await until("document.querySelector('main.page-tasks')")
            note("apply a multi-field task sort in WebKit")
            try await until("document.querySelector('.task-panel .task-sort-trigger')")
            _ = try await execute("document.querySelector('.task-panel .task-sort-trigger').click()")
            try await until("document.querySelector('.task-sort-menu')?.offsetWidth > 0")
            _ = try await execute("""
                Array.from(document.querySelectorAll('.ts-presets button'))
                    .find(button => button.textContent === '截止优先').click()
                """)
            try await until("document.querySelectorAll('.ts-rules li').length === 2 && document.querySelector('.ts-finished input').checked")
            _ = try await execute("document.querySelector('.task-sort-menu .ts-bottom button').click()")
            try await until("!document.querySelector('.task-sort-menu') && document.querySelector('.task-sort-trigger small')?.textContent === '2'")
            app.command("route", route: "today")
            try await until("document.querySelector('.home-compose')")
            app.window.setContentSize(minimum)
            try await until("innerHeight <= \(Int(minimum.height) + 1)")
            try await until(
                """
                document.querySelector('.home-compose').getBoundingClientRect().bottom <= innerHeight &&
                document.querySelector('.day-list .quick').getBoundingClientRect().bottom <=
                    document.querySelector('.home-compose').getBoundingClientRect().top &&
                document.documentElement.scrollHeight <= innerHeight + 1
                """)
            try await checkHistorySwipe()
            app.window.setFrame(initialFrame, display: true)
            if ProcessInfo.processInfo.environment["DESKTOP_TEST_REOPEN"] == "1" {
                note("relaunch with saved settings and a deep link")
                try await until("document.querySelector('.dock a').getAttribute('aria-label')==='随手记'")
                app.application(NSApp, open: [URL(string: "soulstack://open/notes")!])
                try await until("document.querySelector('.nt-editor .cm-content')?.textContent.includes('这段文字')")
                try await until("(await (await fetch('/api/notes')).json()).pages.length===1")
                return
            }
            try await until(
                "window.isSecureContext && window.crypto?.randomUUID && navigator.clipboard && navigator.mediaDevices?.getUserMedia && window.AudioContext"
            )
            note("open workspace and settings pages under WebKit")
            for page in [
                "tasks", "calendar", "projects", "chat", "learning", "meetings", "automations", "people",
                "memory", "modules", "history", "trash", "notifications", "workspaces", "birthdays", "review",
                "tools", "today",
            ] {
                app.command("route", route: page)
                let selector = page == "calendar" ? "main.page-tasks [data-task-view=calendar] .cal-cell" : "main.page-\(page)"
                try await until(
                    "document.querySelector('\(selector)') && !document.querySelector('main .loading') && document.querySelector('main').innerText.length > 0"
                )
            }
            try await until("!desktopErrors.length")
            note("approval settings open in WebKit and cancellation leaves permissions unchanged")
            app.command("route", route: "chat")
            try await until("document.querySelector('.policy-trigger:not(:disabled)')")
            _ = try await execute("document.querySelector('.policy-trigger').click()")
            try await until("document.querySelector('.approval-settings[open] .policy-options input')")
            _ = try await execute(#"document.querySelector('.approval-settings [aria-label="待办 · 更新"]').click()"#)
            try await until("document.querySelector('.approval-settings .policy-row input').indeterminate")
            _ = try await execute("document.querySelector('.approval-settings footer .primary').click()")
            try await until("document.querySelector('.approval-settings h3')?.innerText.includes('1 项')")
            _ = try await execute("document.querySelector('.approval-settings header button').click()")
            try await until("!document.querySelector('.approval-settings[open]') && (await (await fetch('/api/state')).json()).approvalSettings.enabled.length===0")
            note("install media downloads in the extension center and open its workbench")
            app.command("route", route: "modules")
            try await until("document.querySelector('[data-module-id=media-downloads]')")
            _ = try await execute("""
                Array.from(document.querySelectorAll('[data-module-id=media-downloads] button'))
                    .find(b => b.textContent.includes('安装模块')).click()
                """)
            try await until("document.querySelector('[data-module-id=media-downloads]').innerText.includes('打开工作台')")
            app.application(NSApp, open: [URL(string: "soulstack://open/media-downloads")!])
            try await until("document.querySelector('.md-compose textarea') && document.querySelector('.md-queue')")
            _ = try await execute("document.querySelector('.md-modes button:last-of-type').click()")
            try await until("document.querySelector('.md-compose [name=source] option[value=bookmarks]')")
            try await until("!desktopErrors.length")
            app.command("route", route: "today")
            try await until("document.querySelector('.home-compose')")
            note("customize pinned items through ⌘,")
            try key(",")
            try await until("document.querySelector('.dock-editor[open]')")
            _ = try await execute(#"document.querySelector('[aria-label="固定 笔记"]').click()"#)
            try await until("document.querySelector('[data-dock-item=notes]')")
            for _ in 1...5 {
                _ = try await execute(
                    #"document.querySelector('[aria-label="上移 笔记"]').click(); await new Promise(r=>setTimeout(r,35))"#
                )
            }
            _ = try await execute(#"document.querySelector('[aria-label="编辑 笔记"]').click()"#)
            try await until("document.querySelector('.dock-editor [data-customize] input')")
            _ = try await execute(
                """
                    const input=document.querySelector('.dock-editor [data-customize] input')
                    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'随手记')
                    input.dispatchEvent(new InputEvent('input',{bubbles:true}))
                    document.querySelector('[aria-label="图标 书签"]').click()
                """)
            try await until("document.querySelector('.de-preview button').textContent === '随手记'")
            try await snapshot("desktop-editor")
            _ = try await execute("document.querySelector('.de-save').click()")
            try await until(
                "!document.querySelector('.dock-editor') && document.querySelector('.dock a').dataset.port==='notes'"
            )
            note("open first shortcut and create a note via ⌘N")
            try key("1")
            try await until("document.querySelector('.nt-library')")
            try key("2")
            try await until("document.querySelector('.dock .today.active')")
            try key("n")
            try await until("document.activeElement.matches('.nt-editor .cm-content')")
            _ = try await execute(
                """
                    const input=document.querySelector('.nt-editor .cm-content')
                    input.focus()
                    document.execCommand('insertText',false,'记住桌面上的这段文字。')
                """)
            try await until("document.querySelector('.nt-editor .cm-content').textContent.includes('这段文字')")
            try await until("document.querySelector('.nt-document .nt-footer [role=status]')?.textContent === '已保存'")
            try await until(
                "(await (await fetch('/api/notes/'+location.hash.split('/')[1])).json()).markdown.includes('这段文字')")
            try await snapshot("desktop-note")
            note("native WKDownload for Markdown and Blob")
            _ = try await execute(
                """
                    const a = document.createElement('a')
                    a.href='/api/notes/'+location.hash.split('/')[1]+'/export'
                    a.download=''
                    document.body.append(a); a.click(); a.remove()
                """)
            for _ in 0..<60 where downloaded.isEmpty { try await Task.sleep(nanoseconds: 100_000_000) }
            guard let out = downloaded.first else { throw Failure(description: "markdown export") }
            let contents = try String(contentsOf: out, encoding: .utf8)
            try require(contents.contains("这段文字"), "markdown content")
            _ = try await execute(
                """
                    const a=document.createElement('a')
                    a.href=URL.createObjectURL(new Blob(['local export'],{type:'text/plain'}))
                    a.download='local.txt'; document.body.append(a); a.click(); a.remove()
                """)
            for _ in 0..<60 where downloaded.count < 2 { try await Task.sleep(nanoseconds: 100_000_000) }
            try require(downloaded.count == 2, "blob export")
            let text = try String(contentsOf: downloaded[1], encoding: .utf8)
            try require(text == "local export", "blob content")
            note("verify external links are handed off, never loaded in the workspace")
            _ = try await execute(
                """
                    const a=document.createElement('a')
                    a.href='https://example.invalid/soulstack-test'
                    a.rel='noopener noreferrer'; a.target='_blank'
                    document.body.append(a); a.click(); a.remove()
                """)
            for _ in 0..<25 where externalLink == nil { try await Task.sleep(nanoseconds: 100_000_000) }
            try require(app.workspace.isWorkspace(app.web.url), "external navigation")
            try require(externalLink?.host == "example.invalid", "external link hand-off")
            note("⌘K, history and hidden window")
            try key("k")
            try await until("document.querySelector('dialog.search-window[open]')")
            _ = try await execute(
                "document.querySelector('.search-window').dispatchEvent(new Event('cancel',{cancelable:true}))")
            try await until("!document.querySelector('dialog.search-window[open]')")
            try key("2")
            try await until("document.querySelector('.dock .today.active')")
            try key("[")
            try await until("document.querySelector('.nt-editor .cm-content')")
            try require(
                app.windowShouldClose(app.window) == false && !app.window.isVisible, "close preserves state")
            app.window.orderFrontRegardless()
            note("reload keeps preferences and note")
            app.reloadWorkspace()
            for _ in 0..<130 where reloads == 0 { try await Task.sleep(nanoseconds: 100_000_000) }
            try require(reloads > 0, "reload")
            try await until("document.querySelector('.dock a').getAttribute('aria-label')==='随手记'")
            try await until("document.querySelector('.nt-editor .cm-content')?.textContent.includes('这段文字')")
        }
    }
#endif
