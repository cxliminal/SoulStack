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
                let seconds: UInt64 = ProcessInfo.processInfo.environment["SOULSTACK_DESKTOP_TURNS"] == nil ? 95 : 230
                try? await Task.sleep(nanoseconds: seconds * 1_000_000_000)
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
                    "return [location.hash,document.visibilityState,document.querySelector('main')?.className,document.body.innerText.slice(0,320),window.qaTrace,window.qaFeedback,window.qaTurns,window.audioCheck?.input?.state,window.audioCheck?.sink?.stream?.active,...desktopErrors]"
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
        private func until(_ expr: String, allowingPlaybackOf seconds: Double = 0, timeout: Double = 7.5) async throws {
            // The wait for a reply starts before the fixture finishes playing.
            let polls = max(100, Int(ceil(timeout / 0.075))) + Int(ceil(min(seconds, 60) / 0.075))
            for _ in 0..<polls {
                // An occluded WKWebView can freeze CSS entrance animations
                // before the first frame. Test final geometry in that case.
                if try await execute("""
                    if (document.hidden) {
                        for (const anim of document.getAnimations()) {
                            if (anim.playState === 'running' && Number.isFinite(anim.effect?.getComputedTiming().endTime)) {
                                anim.finish()
                            }
                        }
                    }
                    return !!(\(expr))
                    """) as? Bool == true { return }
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

        // Only the isolated, web-backed test instance uses this generated
        // signal. Audio is never connected to the speakers or microphone.
        private func checkRecording() async throws {
            guard let clip = ProcessInfo.processInfo.environment["DESKTOP_TEST_AUDIO"],
                  !app.service.ownsService else { return }
            note("WebKit records synthetic speech, captions it, saves and reopens its transcript")
            let path = URL(fileURLWithPath: clip)
            try require(path.lastPathComponent == "qa-meeting.wav", "expected QA speech")
            let content = try Data(contentsOf: path).base64EncodedString()
            let simulatedPlayback = ProcessInfo.processInfo.environment["SOULSTACK_DESKTOP_FIXTURE_DIR"] != nil
            _ = try await execute("""
                const input = new AudioContext()
                await input.resume()
                const sink = input.createMediaStreamDestination()
                const voice = input.createBufferSource()
                voice.buffer = await input.decodeAudioData(Uint8Array.from(atob('\(content)'),c=>c.charCodeAt(0)).buffer)
                voice.connect(sink)
                const quiet=input.createConstantSource()
                quiet.offset.value=0
                quiet.connect(sink)
                quiet.start()
                window.qaTrace=[]
                // Hold the patched JS wrappers across WebKit garbage collections.
                // The native permission delegate independently denies hardware.
                window.qaDevices = navigator.mediaDevices
                window.qaLocks = navigator.locks
                if(navigator.locks){
                    const request=navigator.locks.request.bind(navigator.locks)
                    navigator.locks.request=(name,opt,cb)=>{
                        window.qaTrace.push('request '+name.slice(0,20))
                        return request(name,opt,lock=>{
                            window.qaTrace.push('granted '+!!lock)
                            return cb(lock)
                        })
                    }
                }
                Object.defineProperty(navigator.mediaDevices,'getUserMedia',{
                    configurable:true,value: async () => {
                        window.qaTrace.push('microphone')
                        return sink.stream
                    }
                })
                window.audioCheck = {input,sink,voice,quiet}
                """)
            app.command("new-recording")
            try await until("document.querySelector('.consent-box input')?.checked === false")
            _ = try await execute("""
                document.querySelector('.consent-box input').click()
                Array.from(document.querySelectorAll('[data-page-surface] button')).find(b=>b.textContent.trim()==='进入会议并准备录音').click()
                """)
            try await until("document.querySelector('.meeting-live-lines')")
            app.command("route", route: "tasks")
            try await until("document.querySelector('main.page-tasks') && document.querySelector('.media-dock')?.innerText.includes('录音中')")
            _ = try await execute("""
                await new Promise(resolve => {
                    audioCheck.voice.onended = resolve
                    audioCheck.voice.start(audioCheck.input.currentTime+0.55)
                })
                """)
            // The clip was played entirely on a different screen. Check its
            // captions and original input before restoring the studio.
            try await until("document.querySelector('.meeting-live-list')?.textContent.includes('会议') && audioCheck.sink.stream.active", timeout: 30)
            _ = try await execute("document.querySelector('.media-dock .media-restore').click()")
            try await until("!document.querySelector('.media-dock') && document.querySelector('.meeting-live-list')?.innerText.includes('会议') && qaTrace.filter(t=>t==='microphone').length===1")
            note("PASS: WebKit kept the microphone and real-time captions across route changes")
            _ = try await execute("""
                Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()==='停止并保存录音').click()
                """)
            try await until("document.querySelector('[data-job-status=done]') && document.querySelector('.transcript-list')?.innerText.includes('会议')", timeout: 60)
            try await until("audioCheck.sink.stream.getTracks().every(track=>track.readyState==='ended')")
            note("PASS: WebKit live captions, saved audio and offline transcript")
            note("WebKit sends local speech to a stub Agent, interrupts the reply, then hangs up")
            let rounds = max(1, min(12, Int(ProcessInfo.processInfo.environment["SOULSTACK_DESKTOP_TURNS"] ?? "1") ?? 1))
            let pause = path.deletingLastPathComponent().appendingPathComponent("qa-interrupt.wav")
            let interrupt = try Data(contentsOf: pause).base64EncodedString()
            _ = try await execute("""
                const config=await fetch('/api/voice/config',{
                    method:'POST',headers:{'Content-Type':'application/json','X-Soul-Stack':'local'},
                    body:JSON.stringify({version:1,sttEngine:'local',silenceMs:1400,ttsEngine:'macos',ttsVoice:'Tingting'})
                })
                if (!config.ok) throw Error('test voice config')
                // Test the system voice at zero volume. Neither this nor the
                // encoded-file fallback should reach the computer's speakers.
                const synth=window.speechSynthesis
                const speak=synth.speak.bind(synth)
                const cancel=synth.cancel.bind(synth)
                const play=HTMLMediaElement.prototype.play
                window.qaTurns=0
                synth.cancel=()=>{
                    if(window.qaCutAt && window.qaFeedback && !window.qaFeedback.stop)
                        window.qaFeedback.stop=Math.round(performance.now()-window.qaCutAt)
                    cancel()
                }
                const speaking=mode=>{
                    const now=performance.now()
                    window.qaFeedback={mode,asr:Math.round(window.lastVoiceResponse-window.qaTail),
                        playback:Math.round(now-window.qaTail),turn:window.qaTurns}
                }
                const request=window.fetch
                window.fetch=async(...args)=>{
                    const start = performance.now()
                    const res=await request(...args)
                    const path=new URL(res.url).pathname
                    if(['/api/threads','/api/state','/api/speech'].includes(path)) {
                        window.qaTrace.push(path+' '+res.status+' '+Math.round(performance.now()-start)+'ms')
                    }
                    if (res.url.endsWith('/api/chat')) window.qaTurns++
                    if (res.url.includes('/api/voice/transcribe?')&&!res.url.includes('partial=1'))
                        window.lastVoiceResponse=performance.now()
                    return res
                }
                synth.speak=u=>{
                    if(!u.voice?.localService) throw Error('test requires on-device playback')
                    u.volume=0
                    u.addEventListener('start',()=>{
                        speaking(u.voice.name)
                    })
                    if (\(simulatedPlayback ? "true" : "false")) {
                        // Keep the utterance pending until interrupted, without
                        // starting any speech synthesis in fixture-only mode.
                        queueMicrotask(()=>u.dispatchEvent(new Event('start')))
                    } else speak(u)
                }
                HTMLMediaElement.prototype.play=function(...args) {
                    this.muted=true
                    this.addEventListener('playing',()=>{
                        speaking('file')
                    },{once:true})
                    return play.apply(this,args)
                }
                window.restoreVoice=()=>{
                    window.fetch=request
                    delete synth.speak
                    delete synth.cancel
                    delete window.qaPlay
                    HTMLMediaElement.prototype.play=play
                    delete window.qaFeedback
                }
                window.audioCheck.quiet.stop()
                const {input,voice:old}=window.audioCheck
                const pause=await input.decodeAudioData(Uint8Array.from(atob('\(interrupt)'),c=>c.charCodeAt(0)).buffer)
                const sink=input.createMediaStreamDestination()
                // A real microphone has an active render graph before speech
                // starts. Keep the injected track clock running between clips.
                const quiet=input.createConstantSource()
                quiet.offset.value=0
                quiet.connect(sink)
                quiet.start()
                window.audioCheck={input,sink,quiet}
                window.qaPlay=interrupt=>{
                    const source=input.createBufferSource()
                    const data=source.buffer=interrupt?pause:old.buffer
                    source.connect(sink)
                    const offset=interrupt?0.08:0.55
                    const samples=data.getChannelData(0)
                    const audible=x=>Math.abs(x)>0.01
                    const at=interrupt?samples.findIndex(audible):samples.findLastIndex(audible)
                    const ms=performance.now()+1000*(offset+at/data.sampleRate)
                    if(interrupt) window.qaCutAt=ms
                    else {
                        window.qaCutAt=0
                        window.qaFeedback=null
                        window.qaTail=ms
                    }
                    source.start(input.currentTime+offset)
                    return data.duration + offset
                }
                Object.defineProperty(navigator.mediaDevices,'getUserMedia',{
                    configurable:true,value: async () => {
                        window.qaTrace.push('voice microphone '+input.state)
                        return sink.stream
                    }
                })
                """)
            app.command("route", route: "voice")
            try await until("Array.from(document.querySelectorAll('button')).some(b=>!b.disabled && b.textContent.trim()==='开始语音通话') && document.querySelector('.voice-stage').innerText.includes('本机智能识别')")
            _ = try await execute("Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()==='开始语音通话').click()")
            for round in 1...rounds {
                try await until("document.querySelector('.voice-orb.state-listening')")
                let duration = try await execute("return window.qaPlay(false)") as? Double ?? 0
                try await until("window.qaFeedback && document.querySelector('.voice-caption.ai')?.innerText.includes('已收到会议问题')", allowingPlaybackOf: duration)
                _ = try await execute("window.qaPlay(true)")
                try await until("window.qaFeedback?.stop && document.querySelector('.voice-stage').innerText.includes('已暂停播报')")
                try await until("window.qaTurns === \(round) && !window.speechSynthesis.speaking")
                let playback = try await execute("return JSON.stringify(window.qaFeedback)") as? String ?? ""
                note("Muted WebKit call (ms) " + playback)
            }
            _ = try await execute("document.querySelector('.voice-hangup-btn').click()")
            try await until("audioCheck.sink.stream.getTracks().every(track=>track.readyState==='ended')")
            _ = try await execute("""
                window.restoreVoice()
                audioCheck.quiet.stop()
                await audioCheck.input.close()
                delete window.audioCheck
                delete navigator.mediaDevices.getUserMedia
                delete window.qaDevices
                delete window.qaLocks
                """)
            try require(!app.meetingAudio.active && app.web.microphoneCaptureState != .active, "unexpected hardware use")
            note("PASS: WebKit hands-free speech, model reply and microphone cleanup")
        }

        private func sideButton(_ number: UInt32) throws {
            for type in [CGEventType.otherMouseDown, .otherMouseUp] {
                guard let raw = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: .zero, mouseButton: .center)
                else { throw Failure(description: "side button") }
                raw.setIntegerValueField(.mouseEventButtonNumber, value: Int64(number))
                guard let event = NSEvent(cgEvent: raw) else { throw Failure(description: "mouse event") }
                app.window.sendEvent(event)
            }
        }

        private func checkHistorySwipe() async throws {
            note("horizontal navigation keeps the live scene after resizing")
            try require(!app.web.allowsBackForwardNavigationGestures, "WebKit can cover the scene with an empty preview")
            try await until("getComputedStyle(document.documentElement).overscrollBehaviorX === 'none'")
            note("mouse side buttons use the same route stack as the toolbar")
            try sideButton(3)
            try await until("document.querySelector('main.page-tasks')")
            try sideButton(4)
            try await until("location.hash === '#today' && !document.querySelector('main.page-tasks')")
            try await until("""
                (() => {
                    const board = document.querySelector('.widget-board')
                    return board && board.scrollWidth <= board.clientWidth + 1
                })()
                """)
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
                if (!document.hidden) await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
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
            try require(DesktopLinks.route(URL(string: "soulstack://open/video-encoder")!) == "video-encoder",
                        "video encoder page")
            for path in [
                "soulstack://open/media-downloads?url=example", "soulstack://open/media-downloads/start",
                "soulstack://open/video-encoder?input=example", "soulstack://open/video-encoder/start",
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
            note("weather uses the test location without a system permission prompt")
            try await until("""
                (() => {
                    const weather = JSON.parse(localStorage.getItem('soulstack.weather.live.v2'))
                    const place = weather?.location
                    return place?.source === 'native' && place.latitude === 31.2 && place.longitude === 121.4
                        && place.city === '测试城市' && weather.current.temperature === 19
                })()
                """)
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
                "tasks", "calendar", "projects", "chat", "learning", "meetings", "voice", "automations", "people",
                "memory", "modules", "history", "trash", "notifications", "workspaces", "birthdays", "review",
                "tools", "today",
            ] {
                app.command("route", route: page)
                let selector = page == "calendar" ? "main.page-tasks [data-task-view=calendar] .cal-cell" : "main.page-\(page)"
                try await until(
                    "document.querySelector('\(selector)') && !document.querySelector('main .loading') && document.querySelector('main').innerText.length > 0"
                )
                if page == "voice" {
                    try await until("document.querySelectorAll('.voice-scenes button').length===4 && document.querySelector('.voice-stage')")
                    try await until("window.webkit?.messageHandlers?.soulMeetingAudio && !document.querySelector('.media-dock')")
                    try require(!app.meetingAudio.active, "passive screens must not begin recording")
                }
                if page == "meetings" {
                    try await until("document.querySelector('main').innerText.includes('开始会议录音')")
                }
            }
            try await until("!desktopErrors.length")
            note("meeting shortcut opens a consent form without recording")
            app.command("new-recording")
            try await until("document.querySelector('.consent-box input')?.checked === false")
            try require(!app.meetingAudio.active && app.web.microphoneCaptureState != .active, "premature capture")
            _ = try await execute("Array.from(document.querySelectorAll('[data-page-surface] button')).find(b=>b.textContent.trim()==='取消').click()")
            try await until("!document.querySelector('[data-page-surface]')")
            try await checkRecording()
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
            note("open the video encoder from a deep link, install it and verify its workbench")
            app.application(NSApp, open: [URL(string: "soulstack://open/video-encoder")!])
            try await until("document.querySelector('main.page-modules')?.innerText.includes('视频编码处理')")
            app.command("route", route: "modules")
            try await until("document.querySelector('[data-module-id=video-encoder]')")
            _ = try await execute("""
                Array.from(document.querySelectorAll('[data-module-id=video-encoder] button'))
                    .find(b => b.textContent.includes('安装模块')).click()
                """)
            try await until("document.querySelector('[data-module-id=video-encoder]').innerText.includes('打开工作台')")
            app.application(NSApp, open: [URL(string: "soulstack://open/video-encoder")!])
            try await until("document.querySelector('main.page-video-encoder [data-testid=video-encoder-workbench]')")
            try await until("!desktopErrors.length")
            note("install Folia and load the default Partita stage in the native preview")
            app.command("route", route: "modules")
            try await until("document.querySelector('[data-module-id=music-player]')")
            _ = try await execute("""
                const card = document.querySelector('[data-module-id=music-player]')
                Array.from(card.querySelectorAll('button')).find(b => b.textContent.includes('安装模块'))?.click()
                """)
            try await until("document.querySelector('[data-module-id=music-player]').innerText.includes('打开工作台')")
            _ = try await execute("document.querySelector('[data-module-id=music-player] .mod-btn-main').click()")
            try await until("document.querySelector('.mp-hero-actions')")
            try await until("Array.from(document.querySelectorAll('.mp-tabs button')).some(b => b.textContent.trim() === '歌单')")
            _ = try await execute("""
                Array.from(document.querySelectorAll('.mp-hero-actions button'))
                    .find(b => b.textContent.includes('歌词舞台')).click()
                """)
            try await until("document.querySelector('.mp-stage-frame')?.getAttribute('src')==='/api/music/stage/index.html'")
            _ = try await execute("document.querySelector('.mp-stage-design').click()")
            try await until("document.querySelectorAll('.mp-stage-modes button').length===20 && document.querySelector('.mp-stage-modes').textContent.includes('米偌')")
            _ = try await execute("""
                if (document.querySelector('.mp-stage-design').textContent.includes('简洁'))
                    Array.from(document.querySelectorAll('.mp-stage-modes button'))
                        .find(b => b.textContent.includes('云阶')).click()
                """)
            // The renderer is sandboxed. The parent receives this first row
            // only after the native navigation and lyric parser both succeed.
            try await until("document.querySelector('.mp-stage-design')?.textContent.includes('云阶') && document.querySelector('.mp-stage-current')?.textContent===document.querySelector('.mp-hero h2').textContent", timeout: 11)
            try await until("['云阶参数', '文字参数', '字幕参数'].every(name => Array.from(document.querySelectorAll('.mp-stage-native button')).some(b => b.textContent.includes(name)))")
            _ = try await execute("""
                Array.from(document.querySelectorAll('.mp-stage-native button'))
                    .find(b => b.textContent.includes('字幕参数')).click()
                """)
            try await until("document.querySelector('.mp-stage-frame')?.tabIndex===0 && !document.querySelector('.mp-stage-panel')")
            try await until("document.querySelector('.mp-page audio')?.paused && !desktopErrors.length")
            _ = try await execute("document.querySelector('.mp-stage-close').click()")
            try await until("!document.querySelector('.mp-stage[open]')")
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
            // The test window is a floating accessory. Feed the delegate the
            // same notifications without switching the user's macOS Space.
            note("window, library and focused writing modes are independent")
            app.windowWillEnterFullScreen(Notification(name: NSWindow.willEnterFullScreenNotification, object: app.window))
            let accepted = try await execute("""
                return await window.webkit.messageHandlers.enterSoulFullscreen.postMessage(null)
                """)
            try require(accepted as? Bool == true, "expected native full screen bridge")
            app.windowDidEnterFullScreen(Notification(name: NSWindow.didEnterFullScreenNotification, object: app.window))
            try await until("""
                document.querySelector('.nt-tabs [aria-label="退出窗口全屏"]') &&
                document.querySelector('.workbar').offsetHeight && !document.querySelector('.nt-immersive')
                """)
            _ = try await execute("document.querySelector('.nt-tabs [aria-label=\"应用内全屏\"]').click()")
            try await until("""
                document.querySelector('.nt-immersive .nt-tabs [aria-label="退出应用内全屏"]') &&
                !document.querySelector('.workbar').getClientRects().length &&
                document.querySelector('.nt-shell').getBoundingClientRect().top === 0 &&
                document.querySelector('.nt-shell').clientHeight === innerHeight
                """)
            _ = try await execute("document.querySelector('.nt-tabs [aria-label=\"专注写作\"]').click()")
            try await until("""
                document.querySelector('.nt-zen .nt-exit-zen') &&
                !document.querySelector('.nt-tabs').offsetHeight && !document.querySelector('.nt-footer').offsetHeight &&
                document.querySelector('.nt-document .cm-content').textContent.includes('这段文字')
                """)
            app.windowWillExitFullScreen(Notification(name: NSWindow.willExitFullScreenNotification, object: app.window))
            let leaving = try await execute("""
                return await window.webkit.messageHandlers.exitSoulFullscreen.postMessage(null)
                """)
            try require(leaving as? Bool == true, "expected native exit full screen bridge")
            app.windowDidExitFullScreen(Notification(name: NSWindow.didExitFullScreenNotification, object: app.window))
            try await until("document.querySelector('.nt-zen .nt-tabs [aria-label=\"窗口全屏\"]')")
            _ = try await execute("document.querySelector('.nt-exit-zen').click()")
            try await until("document.querySelector('.nt-immersive .nt-tabs').offsetHeight")
            _ = try await execute("document.querySelector('.nt-tabs [aria-label=\"退出应用内全屏\"]').click()")
            try await until("""
                !document.querySelector('.nt-immersive') && document.querySelector('.workbar').offsetHeight &&
                document.querySelector('.nt-editor .cm-content').textContent.includes('这段文字')
                """)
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
