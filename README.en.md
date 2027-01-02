# SoulStack

**Connect your local agent CLI and manage tasks, notes and projects through chat on your Mac.**

[中文](README.md) · [Latest features](#latest) · [Connect a CLI](#connect) · [From notes to tasks](#example) · [Feature tour](#tour) · [Run from source](#run-from-source) · [User guide in Chinese](docs/guide.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)

[![CI](https://github.com/cxliminal/SoulStack/actions/workflows/ci.yml/badge.svg)](https://github.com/cxliminal/SoulStack/actions/workflows/ci.yml)
[![MIT](https://img.shields.io/badge/license-MIT-297563)](LICENSE)

SoulStack works with **Codex, Antigravity, DeepSeek Harness, Doubao and CodeBuddy** through their local CLIs. Ask your agent to [compare notes](#example), turn [meeting decisions](#tour-meetings) into tasks or [check project progress every week](#tour-schedule). Your notes, tasks and projects stay on your Mac and remain available when you switch engines.

> Make checking the kite exhibition route a priority for tomorrow. The day after, remind me to send volunteers the meeting point.

In this demo the agent proposes two tasks with dates and priorities. Approve either one or both. SoulStack adds the approved tasks to your workspace and keeps a [record of each change](#tour-records).

![Two task proposals from Codex CLI in SoulStack with separate dates, priorities, evidence and approval controls](docs/images/chat-proposals.webp)

<a name="latest"></a>

## Latest features

[Download the v0.3.0 source preview](https://github.com/cxliminal/SoulStack/releases/tag/v0.3.0) · [Changelog](CHANGELOG.md) · [Run from source](#run-from-source)

### v0.3.0 · Local meeting transcription and action approvals

- **Read live captions and get a fresh transcript from the recording.** New meetings default to local-only processing. Install the speech models once to transcribe offline. You can also save audio now and transcribe it later. [Recording setup](docs/voice-meetings.md#第一次使用)
- **Check what was said.** Replay a timestamp to verify names, numbers, units or negations. Supported devices can record and play back the microphone and system audio separately. [First comparison on public recordings](docs/meeting-pilot.md)
- **Turn decisions into tasks.** If you allow an Agent to generate minutes, actions backed by a quote appear in both the meeting and its summary chat. Check the source, dates and destination before approving each action. [Four destinations](docs/meeting-integrations.md#行动项写到哪里)

### More workspace features

- **Local day planning**　In a read-only chat, send `今天先做什么？` or `明天先做什么？` on its own to ask what to do first today or tomorrow. SoulStack checks tasks and free time on your Mac and leaves the calendar untouched. You can preview and confirm time blocks separately.
- **Hourly tasks**　Set a repeat interval of 1–168 whole hours and an optional end time. A two-hour reminder from 23:30 through 03:30 fires at 23:30, 01:30 and 03:30, subject to notification and quiet-hour settings.
- **Global search**　Press ⌘ K and enter `"release checklist" #engineering` to match the full phrase and the exact tag. Use Back after opening a result to return to the search.
- **Today widgets**　Drag cards, resize them to 1×1, 2×1 or 2×2, or align the task list with the weather panel. The workspace syncs custom cards, hidden items and positions. A full month and a 24-hour temperature chart fit beside tasks. [Widget guide](docs/today-and-folia.md)
- **Three chat modes**　Read-only, work and native sessions share a composer and transcript layout. Type `/` in a native Codex session to see commands, or `$` to prepare a local shell command. Ending the session keeps its transcript. [Permission model](docs/agent-modes.md)
- **Evening reports**　The 19:00 template uses China Standard Time. Month-end takes priority, Sundays cover the whole week and Monday through Friday cover the day. Other Saturdays are skipped. [Automation defaults](docs/automatic-mechanisms.md)
- **Folia player**　Install it from Extensions to play local audio or video with matching lyrics. Choose from 20 Folia styles, customize fonts and subtitle rows, follow word highlights and harmonies, adjust timing, or jump to a line. Sign in to QQ Music or KuGou by QR code. This device can remember the login for up to 30 days, subject to the provider’s authorization. Browse liked songs, personal playlists and saved playlists on QQ Music, then import or update playlists in your local library. A personal Navidrome library requires a server URL and API key. [Playback guide](docs/today-and-folia.md)
- **45 wallpapers**　The collection includes 20 cinematic scenes and 12 zodiac reliefs. Choose still, gentle or flowing motion. The app respects reduced motion.
- **iPhone web app**　Install the web app for narrow screens, keyboard support and a recent offline snapshot. The device holds its pairing token. Remote access restricts database, terminal, backup and upload endpoints. [iOS shell](ios/README.md)

- **Multi-channel notifications**　Route task, birthday, focus, learning-review and automation events to macOS, WeChat, WeCom, Feishu, DingTalk, SMTP, Bark, Telegram, Slack, Discord or a custom Webhook. Delivery logs record the account, duration and result, and a failed channel does not block the other destinations.
- **Learning plans and spaced review**　Break a learning plan into stages and tasks, record evidence, reflections and focus time, then review cards with SM-2 or an Ebbinghaus schedule. Resource progress, blockers, heatmaps and next-step suggestions stay in local data.
- **Attachments and media tools**　Chats, tasks and projects accept files and folders with local preview, downloads, approval links and sensitive-path protection. Media extensions handle downloads, live recording, audio extraction and archiving. Video encoding can produce H.264 or HEVC MP4 files while keeping the original.
- **Richer project and task management**　Projects include category trees, manual ordering and multiple views. Tasks support combined filters, saved sorting, automatic reminders, recurrence, overdue status and calendar scheduling. Delete, restore and permanent-delete flows keep associations and audit boundaries explicit.
- **Local-first data boundaries**　SoulStack stores recordings, transcripts, attachments, learning records and notification credentials on the Mac. An online model provider may receive your prompt, relevant records, permitted note excerpts and attachments. SoulStack validates proposals and applies your approval settings before execution.

<a name="connect"></a>

## Connect a local agent CLI

1. **Choose one CLI.** Install Codex (`codex`), Antigravity (`agy`), DeepSeek Harness (`dsh`), Doubao (`doubao`) or CodeBuddy (`codebuddy`). Run it in Terminal and sign in or configure credentials.
2. **Select the engine in SoulStack.** [Start the app](#run-from-source), open More → Model settings (更多 → 模型设置), then refresh the local catalog (刷新本机目录). Choose an available model and reasoning effort. Save the defaults (保存默认设置). These settings apply only to SoulStack.
3. **Send a request from Today or Chat.** The default read-only assistant can consult permitted sources and propose changes. Text chat starts with manual approval. You can [allow automatic updates to existing tasks](#tour-approval) and still review creation, completion and deletion.

![The five local CLI engines, their executable names, available models, reasoning effort and default settings](docs/images/agent-engines.webp)

<details>
<summary>Switch models for one request · 1 screenshot</summary>

Click the model name beside the composer. The one-time option (仅本次对话使用) resets after the next model request. Save a global default (设为全局默认) for future chats, meeting summaries and memory tags. [Scheduled tasks](#tour-schedule) can use their own model. Options depend on [your CLI configuration](docs/guide.md#模型与推理强度).

![Selecting an engine, model and reasoning effort for the next request](docs/images/chat-model.webp)

</details>

**Where your data goes**

The CLI runs on your Mac. If you select an online model, its provider may receive your prompt, relevant records, permitted note excerpts and attachments. Native agents use the CLI’s own tools and permissions. [Compare assistant modes](#tour-agents).

<a name="example"></a>

## Try it with two notes and a follow-up task

A book club plans to host 24 readers. The venue offers two rooms. Use the [sample notebook](docs/notes-example) to see how your agent checks the options.

**Choose the sources.** Import `docs/notes-example` via 笔记库操作 → 导入笔记库. Imported notes start private. Open 管理本次导入的权限 and allow access only to the event plan (活动筹备) and the venue reply (场地回信). Paste this question into Chat.

```text
/问笔记 [[读书会示例/活动筹备]] [[读书会示例/场地回信]] Which room fits everyone? What do I still need to confirm?
```

**Check the evidence.** The reading room seats 18. The larger hall seats 30, but the venue has yet to confirm whether the furniture can move. Click a citation to open the original note. The `/问笔记` command is read-only.

![A comparison of the two rooms with references to the plan and venue reply, unresolved questions and the Wednesday deadline](docs/images/notes-chat.webp)

**Keep the conclusion and schedule the next step.** Save the reply as a note (存为笔记). Then send a separate message such as “Remind me at 9 tomorrow morning to ask if we can move the furniture in the larger hall.” Review and approve the proposal to add it to [Tasks](#tour-tasks). In the [note editor](#tour-asknotes), you can also accept revisions paragraph by paragraph or submit one line of an answer for approval.

<a name="tour"></a>

## Feature tour

**222 screenshots throughout this guide.** Jump to a section, expand its walkthroughs and click any image for full size. These are captures of the running interface in isolated fictional workspaces. Model replies, external services, delivery results and recordings use demo data. Narrow windows show the responsive web layout.

| Area | Walkthroughs |
| --- | --- |
| Getting started | [Connect a local CLI](#connect) · [From notes to tasks](#example) · [Run from source](#run-from-source) |
| Working with agents | [Assistant modes and files](#tour-agents) · [Chat and attachments](#tour-chat) · [Note Q&A and edits](#tour-asknotes) · [Approvals](#tour-approval) · [MCP tools](#tour-mcp) |
| Ongoing work | [Memory](#tour-memory) · [Voice](#tour-voice) · [Meetings and follow-up](#tour-meetings) · [Scheduled tasks and reports](#tour-schedule) |
| Tasks and projects | [Today](#tour-home) · [Tasks](#tour-tasks) · [Projects](#tour-projects) · [Calendar and scheduling](#tour-calendar) · [Reminders and routing](#tour-notify) |
| Notebook | [Writing and journals](#tour-writing) · [Links and tasks](#tour-links) · [Collections](#tour-collections) · [Note access and migration](#tour-vault) |
| Learning and contacts | [Learning and review](#tour-learn) · [Focus and music](#tour-focus) · [People and birthdays](#tour-people) |
| Extensions | [Extensions](#tour-extensions) · [Data Studio](#tour-db) · [GitHub Stars](#tour-stars) · [Media archives](#tour-media) |
| Mac and data | [Navigation and themes](#tour-personal) · [Mac quick capture](#tour-mac) · [History and undo](#tour-records) · [Backup and export](#tour-tools) |

<a name="tour-agents"></a>

## Choose an agent mode for each conversation

[Model settings](#connect) select the CLI that answers. The [mode in the conversation header](docs/agent-modes.md) determines what it can access and how it can act.

| Mode | Example work | Who controls execution |
| --- | --- | --- |
| Read-only assistant (default) | Read permitted notes, search mounted folders or turn a four-week plan into a project and tasks | Proposes changes for manual approval by default. Cannot edit files directly. |
| Work assistant | Organize files, run commands, use skills, call external MCP tools or delegate to read-only subagents | Tool calls and changes to workspace records have separate permissions. |
| Native agent | Use a native Codex session or a supported CLI interface inside SoulStack | The CLI manages its own permissions and approvals. It can access files beyond the starting folder. |

![Choose a mode](docs/images/chat-modes.webp)

<details>
<summary>Folders, local search, file approval and native agents · 4 screenshots</summary>

**Manage folders**

Register a folder for new conversations or mount it in an individual thread. Scope changes start a fresh context.

![Manage folders](docs/images/agent-folders.webp)

**Find the original line**

Use `/搜索` to find matching lines and `/读取` to read a file locally. Use `/问资料` to involve the model.

![Find the original line](docs/images/chat-lookup.webp)

**Check a file change**

Compare the path, existing text and replacement. One-time tool approval is separate from record approval.

![Check a file change](docs/images/chat-work.webp)

**Launch a native agent**

Check the engine and starting folder. The native CLI or local interface retains its own login, file access and network permissions.

![Launch a native agent](docs/images/chat-native.webp)

</details>

[↑ Feature index](#tour)

<a name="tour-chat"></a>

## Chat with an agent, find sources and attach files

Use `/笔记` to search permitted notes and `/读笔记` to read one locally. Ask the model to [compare notes with `/问笔记`](#example).

Keep a thread with its project and also group it into a section for follow-up. Search messages and filenames, reorder, pin, archive and restore threads. Organizing conversations leaves file permissions unchanged.

**Attach files or folders**

Use the paperclip, paste or drag files. Review content before sending. Each turn accepts up to 500 files, 64 MB each and 128 MB combined.

![Attach files or folders](docs/images/chat-attachment.webp)

<details>
<summary>Preview before sending · 1 screenshot</summary>

**Preview before sending**

Check a draft. Text, code, spreadsheets, PDFs with text and common images can be shared with a model. Audio and video can be previewed locally.

![Preview before sending](docs/images/chat-preview.webp)

</details>

<details>
<summary>Threads, ordering, bulk actions and activity · 4 screenshots</summary>

**Organize a thread**

Rename, pin, copy a local link, mark unread or change the project and section.

![Organize a thread](docs/images/chat-sidebar.webp)

**Order conversations**

Sort by activity, creation date or title. Drag a thread within a group to switch to manual order.

![Order conversations](docs/images/chat-sort.webp)

**Bulk organization**

Move or archive multiple threads. A section such as “Follow up this week” can span projects.

![Bulk organization](docs/images/chat-multi.webp)

**Activity inbox**

Press ⌘⌥U to filter running, pending, failed, unread and scheduled threads. Marking all read leaves approvals untouched.

![Activity inbox](docs/images/chat-activity.webp)

</details>

[↑ Feature index](#tour)

<a name="tour-asknotes"></a>

## Notes · Asking the assistant

You can [cite notes in Chat](#example) or work directly in the editor. Open the event plan (活动筹备), choose 问这篇笔记 → 添加来源 and add the venue reply (场地回信). Select 提取行动项 to extract action items, then ask the agent (向 Agent 提问).

**Ask across notes**

Ask about a selection, chapter or several notes, then check the cited versions and lines.

![Ask across notes](docs/images/notes-agent.webp)

<details>
<summary>Sources, context review, selective edits, proposals and clips · 5 screenshots</summary>

**Choose sources**

Find permitted notes by link, folder or recency and add project records, tasks, meeting excerpts or files.

![Choose sources](docs/images/notes-sources.webp)

**Inspect before sending**

Check the provider and exact excerpts that an online model will receive.

![Inspect before sending](docs/images/notes-inspect.webp)

**Accept by paragraph**

Edit and select passages to insert, append, replace or save as a private draft.

![Accept by paragraph](docs/images/notes-review-ai.webp)

**Submit a proposal**

Choose 提议待办、项目或记忆, select a line from the reply and pick 新增待办. Check the task and deadline, submit it for review (提交审批), then approve it in Chat to create the task.

![Submit a proposal](docs/images/notes-propose.webp)

**Save an excerpt**

Save a reply privately, append to a note or link the source without copying it.

![Save an excerpt](docs/images/notes-clip.webp)

</details>

[↑ Feature index](#tour)

<a name="tour-approval"></a>

## Proposals and approvals

Text proposals start with manual review. You can allow updates to existing tasks while keeping creation and deletion manual. New settings apply prospectively. Voice, native agents, schedules, meetings, notes and external MCP have separate rules.

**Grant individual actions**

Expand a module and select specific actions. The all-automatic option includes currently listed deletions, commands and external tools.

![Grant individual actions](docs/images/chat-grant.webp)

<details>
<summary>Permissions, evidence, batch review and receipts · 5 screenshots</summary>

**Confirm the scope**

Check the proposed permissions. Existing proposals stay pending and future action types start with manual review.

![Confirm the scope](docs/images/chat-grant-confirm.webp)

**Inspect the evidence**

Compare the proposal with the original message, affected record and dates. Reject it to leave that change unapplied.

![Inspect the evidence](docs/images/chat-evidence.webp)

**Review across threads**

Collect pending items from several threads. Long plans can be generated in batches and reviewed together.

![Review across threads](docs/images/chat-inbox.webp)

**Check a batch**

Expand individual changes before approval or rejection. Dependencies run in order and stale items can be skipped.

![Check a batch](docs/images/chat-batch.webp)

**Follow a receipt**

Inspect field changes, open the new task or trace it back to the original proposal.

![Follow a receipt](docs/images/data-approval.webp)

</details>

[↑ Feature index](#tour)

<a name="tour-mcp"></a>

## MCP services and tools

Expose selected SoulStack features to clients or add external tools to the work assistant. Configure the two directions independently. MCP access policies are separate from chat approvals.

**Limit client access**

Choose local HTTP or Stdio and a read-only, proposal-based or direct-write policy. Contact details and note access have separate controls. Keep HTTP credentials private.

![Limit client access](docs/images/mcp-access.webp)

<details>
<summary>Tools, playground, external services and audit · 4 screenshots</summary>

**Browse capabilities**

Inspect tools, resources, prompts and arguments. Note access is restricted to authorized content.

![Browse capabilities](docs/images/mcp-tools.webp)

**Try a request**

Call the daily overview with sample parameters and inspect the JSON-RPC response.

![Try a request](docs/images/mcp-play.webp)

**Register an external service**

Configure a process with an environment allowlist or an HTTP endpoint. Probe the tools before enabling them.

![Register an external service](docs/images/mcp-external.webp)

**Audit calls**

Inspect origin, method, outcome and timing for each call.

![Audit calls](docs/images/mcp-audit.webp)

</details>

[↑ Feature index](#tour)

<a name="tour-memory"></a>

## Memory and preferences

Pin lasting preferences and put an expiry date on temporary context. Conflicts are flagged. Confirming a preference guides future requests and leaves existing plans intact.

**Pinned context**

Keep up to 12 core memories. Other confirmed entries are retrieved by topic and candidates await review.

![Pinned context](docs/images/memory-library.webp)

<details>
<summary>Scope, categories, evidence and retrieval · 4 screenshots</summary>

**Scope a memory**

Set tags, category, scope and dates. Tag manually or request model suggestions.

![Scope a memory](docs/images/memory-create.webp)

**Filter the library**

Browse identity, preferences, routines, principles and time-limited context by category or tag.

![Filter the library](docs/images/memory-tags.webp)

**Inspect a suggestion**

Compare three reminder changes behind an 8 pm suggestion. Confirm, ignore or restore it. Observations also cover focus, priorities and learning.

![Inspect a suggestion](docs/images/memory-observe.webp)

**Preview retrieval**

Try a question and compare pinned context with keyword and semantic matches.

![Preview retrieval](docs/images/memory-search.webp)

</details>

[↑ Feature index](#tour)

<a name="tour-voice"></a>

## Voice conversations

Continue a thread or start a call. See your words, the reply and any proposed action together. Type or correct a phrase when speaking is inconvenient.

**From speech to a proposal**

Review the proposed time and task before approval. Turn history and receipts stay visible.

![From speech to a proposal](docs/images/voice-talk.webp)

<details>
<summary>Recognition, speech and approval settings · 1 screenshot</summary>

**Recognition and playback**

Choose browser or offline macOS recognition, hands-free or push-to-talk, playback speed and interruption. Optional spoken codes apply only to single low-risk proposals.

![Recognition and playback](docs/images/voice-settings.webp)

</details>

[↑ Feature index](#tour)

<a name="tour-meetings"></a>

## Meetings, transcripts and follow-up

Suppose someone says, “Send the updated exhibition map to volunteers by Friday.” Find that line and replay it to check the date and owner before adding the task to the project.

1. **Record.** Select the microphone, system audio or both. Confirm you have permission to record. Captions update as people speak. When the meeting ends, SoulStack transcribes the saved audio again.
2. **Review.** Install the base speech pack in 语音设置. For Mandarin, add FireRedASR2 and Paraformer. Apple silicon Macs running macOS 15 or later can also use Qwen3-ASR 1.7B. Search by speaker or keyword, jump to a timestamp and correct a line while keeping its original wording.
3. **Choose whether to use an Agent.** Local-only mode supports recording, transcription, replay, corrections and export. If you enable minutes, Q&A or translation, the selected Agent may send meeting text to an online service. The request for minutes does not include the recording.

In an initial comparison on 21 public Mandarin meeting clips with 16,719 reference characters, character error rates fell from **15.22% to 9.28%** for finalized live captions and from **10.35% to 8.43%** for transcripts. The comparison includes development samples and covers several iterations. Independent evaluation of the final build is incomplete. Check overlapping speech and short numbers in noisy rooms against the audio.

[Setup and hardware](docs/voice-meetings.md) · [Initial results and reproduction steps](docs/meeting-pilot.md) · [Notes and action approvals](docs/meeting-integrations.md)

**Meeting workspace**

Review audio, speakers and transcript beside decisions, proposed actions, discussion points and open questions.

![Meeting workspace](docs/images/meeting-studio.webp)

<details>
<summary>Meeting list, consent, recording and import · 4 screenshots</summary>

**Meeting archive**

Search titles, notes or summaries, check links and counts, and restore deleted meetings before their audio is permanently removed.

![Meeting archive](docs/images/meeting-list.webp)

**Recording consent**

Select a language, link a task, add context and confirm you have permission before recording.

![Recording consent](docs/images/meeting-consent.webp)

**Recording controls**

Return from the status bar, select the speaker and language, resume or stop, and retry saving locally buffered audio after service interruptions.

![Recording controls](docs/images/meeting-record.webp)

**Import audio or text**

Upload a local recording or paste a timestamped bilingual transcript, SRT or VTT subtitles.

![Import audio or text](docs/images/meeting-import.webp)

</details>

<details>
<summary>Speakers, corrections, playback, notes and approval · 5 screenshots</summary>

**Identify speakers manually**

Rename neutral speaker labels or link them to contacts yourself. The app does not infer identities from voices.

![Identify speakers manually](docs/images/meeting-speaker.webp)

**Transcript corrections**

Search by speaker or phrase, correct a line or speaker and retain the original wording alongside the edit.

![Transcript corrections](docs/images/meeting-edit.webp)

**Trace a decision**

Jump from a summary item to the original line, seek to its timestamp or download the recording.

![Trace a decision](docs/images/meeting-evidence.webp)

**Minutes in notes**

Create a note, append to an existing one or link it, keeping checkboxes and links to the source remarks.

![Minutes in notes](docs/images/meeting-notes.webp)

**Approve follow-up actions**

Check the source quote, due date and destination in the meeting or its summary chat. Each task or project needs individual approval. You can also submit study plans and contact suggestions for review.

![Approve follow-up actions](docs/images/meeting-approval.webp)

</details>

[↑ Feature index](#tour)

<a name="tour-schedule"></a>

## Schedule agent check-ins and reports

Start the day with a brief, review the week or check stalled learning plans. The local service computes metrics from actual completion times before a model summarizes selected records. Jobs need the service running and AI reports need a configured model.

**Trace a weekly report**

Review completed work, delays and study time in the inbox. Follow a source back to its record and archive the report when done.

![Trace a weekly report](docs/images/auto-report.webp)

<details>
<summary>Templates, recurrence and data scope · 2 screenshots</summary>

**Start with a template**

Choose daily, weekly, monthly or annual reporting, a workday brief or a learning check. Create a custom job, pause it or run it now.

![Start with a template](docs/images/auto-rules.webp)

**Define scope and frequency**

Set a recurrence or RRULE. Cron opens new threads and Heartbeat follows one. Choose read-only reporting or proposals for review, holiday handling, models, alerts and archiving.

![Define scope and frequency](docs/images/auto-edit.webp)

</details>

[↑ Feature index](#tour)

<a name="tour-home"></a>

## Today and global search

See the next reminder, pending approvals and the day's work in one place. Long task lists scroll inside their panel, leaving the composer ready for messages, attachments, voice or a private note.

**Your daily workspace**

Capture a task, check it off, switch dates or start a focus session.

**Find time for a task**

On the host Mac, ask `今天先做什么？` or `明天先做什么？` as a standalone message in read-only chat. SoulStack checks tasks, reminders, meetings and time blocks locally. When a task fits an opening, choose 预览排程 to review it. You can confirm the calendar change or cancel the preview, and undo a confirmed change from the conversation.

![Today with a weekly calendar, reminders, tasks and a persistent composer for quick notes, chat and voice](docs/images/home-today.webp)

<details>
<summary>Calendar, capture, search and narrow windows · 5 screenshots</summary>

**Weekly and monthly calendars**

Expand the week to a month or open the task calendar at the selected date.

![Weekly and monthly calendars](docs/images/home-month.webp)

**Capture an idea**

Save a private note with 存笔记 or send the draft to the current assistant with the arrow.

![Capture an idea](docs/images/home-note.webp)

**Search across modules**

Use ⌘K or Ctrl K, preview matching records, then press Enter to open one or Esc to return.

Combine keywords with spaces, quote an exact phrase, or use `#design` to match a tag. Type `>` to find actions. On the host Mac, search for `>安排明天` to draft a question about tomorrow. You can edit it before sending.

![Search across modules](docs/images/home-search.webp)

**Find every destination**

Open More to reach installed extensions, projects, workspace pages, settings and navigation controls.

![Find every destination](docs/images/home-more.webp)

**Narrow windows**

The responsive layout moves navigation to the bottom and keeps capture within reach.

<a href="docs/images/home-mobile.webp"><img src="docs/images/home-mobile.webp" width="320" alt="Narrow windows"></a>

</details>

[↑ Feature index](#tour)

<a name="tour-tasks"></a>

## Tasks

Start with a title, break the work into steps, then connect the files, people and meetings you need. Seven views share the same tasks and filters. [Choose from 14 sort fields](docs/mac-app.md#待办排序) or put tasks in your own order.

A task can be **not started, in progress, delayed, completed or cancelled**. A missed deadline triggers a delay. Missing a planned date alone does not.

**Quick entry and status**

New tasks start as unstarted, can move to in progress, completed or canceled, and show as overdue automatically once the deadline passes.

![Quick entry and status](docs/images/tasks-list.webp)

<details>
<summary>Capture, steps, progress, people and files · 5 screenshots</summary>

**Dates and reminders**

Set a planned date and a separate deadline, then review or disable the standard reminders one day and 15 minutes in advance.

![Dates and reminders](docs/images/tasks-create.webp)

**Steps and progress**

Track checklist progress, add tags and an estimate, or start a focus session, meeting or AI conversation from the task.

![Steps and progress](docs/images/tasks-detail.webp)

**Work log**

Record updates, decisions, blockers and reflections, attach evidence and pin key decisions.

![Work log](docs/images/tasks-notes.webp)

**People and resources**

Keep design links, collaborators and their roles, meetings and focus history with the task and link it to a project or study plan.

![People and resources](docs/images/tasks-relations.webp)

**File previews**

Drag or paste files, add entire folders, preview a draft and download the original.

![File previews](docs/images/tasks-attachment.webp)

</details>

<details>
<summary>Dates, reminders and recurrence · 3 screenshots</summary>

**Date picker**

Press Enter to open the calendar and jump to a month, year or suggested day.

![Date picker](docs/images/tasks-date.webp)

**Custom reminders**

Type or scroll to set a manual reminder, choose delivery channels and let automatic reminders follow schedule changes.

![Custom reminders](docs/images/tasks-time.webp)

**Recurring tasks**

Repeat every 1–168 hours with an optional end date and time, daily, on weekdays or Chinese working days, weekly, monthly or after completion. Edit one occurrence or the series and inspect its history.

![Recurring tasks](docs/images/tasks-repeat.webp)

</details>

<details>
<summary>Filters, sources, sorting and shortcuts · 5 screenshots</summary>

**Combined filters**

Narrow the list by date, status, source, project, priority and keywords to find high-priority work for the exhibition.

![Combined filters](docs/images/tasks-filter.webp)

**Related events**

Open a milestone or meeting from the source filter or jump to its date without counting the event as another task.

![Related events](docs/images/tasks-sources.webp)

**Saved sort rules**

Compare deadlines first, then priority and estimated time, and save the combination with completed and canceled tasks last.

![Saved sort rules](docs/images/tasks-sort.webp)

**Manual ordering**

Drag a handle, click it to move a task to the top or bottom, or use ⌥↑ and ⌥↓ to reorder visible rows.

![Manual ordering](docs/images/tasks-manual.webp)

**Context menu**

Right-click a task to change its status, priority or planned day, duplicate it or start a focus session.

![Context menu](docs/images/tasks-menu.webp)

</details>

<details>
<summary>Boards, Gantt, tables, quadrants and narrow windows · 7 screenshots</summary>

**Status board**

Drag cards between stages or add tasks directly to a column while the overdue column updates automatically.

![Status board](docs/images/tasks-board.webp)

**Board grouping**

Group by priority, project or time and drag a card to change the corresponding task field.

![Board grouping](docs/images/tasks-priority.webp)

**Cards**

Compare descriptions, projects, tags and deadlines side by side and click a circle to complete a task.

![Cards](docs/images/tasks-cards.webp)

**Gantt chart**

Compare planned dates and deadlines by project across a week, month or quarter with a red line marking today.

![Gantt chart](docs/images/tasks-gantt.webp)

**Table**

Click a column heading to sort, Shift-click another to add a rule and update task status in place.

![Table](docs/images/tasks-table.webp)

**Priority matrix**

High priority marks importance, while approaching deadlines, planned days and manual reminders determine urgency.

![Priority matrix](docs/images/tasks-matrix.webp)

**Narrow screens**

Select a day, open filters and use the plus button to create a task for that date.

<a href="docs/images/tasks-mobile.webp"><img src="docs/images/tasks-mobile.webp" width="320" alt="Narrow screens"></a>

</details>

[↑ Feature index](#tour)

<a name="tour-projects"></a>

## Projects

Plan an exhibition by setting milestones, then break each delivery into tasks for proofreading, purchasing and print proofs. Progress reflects completed tasks across Projects, Today and Tasks. Moving a project to Trash preserves its tasks.

**Project workspace**

Track the goal, dates and completion ratio, inspect milestones, start a conversation or write a linked note.

![Project workspace](docs/images/projects-detail.webp)

<details>
<summary>Goals, milestones, tasks and attachments · 4 screenshots</summary>

**Project settings**

Set the goal, description, status, category and dates, then review reminders.

![Project settings](docs/images/projects-edit.webp)

**Milestones**

Track milestones independently and receive default reminders three days and one day before each deadline at 09:00 Beijing time.

![Milestones](docs/images/projects-milestone.webp)

**Linked tasks**

Switch among all seven task views and keep separate sort settings for each project.

![Linked tasks](docs/images/projects-linked.webp)

**Project files**

Preserve folder structure while previewing, downloading or replacing project documents independently of task files.

![Project files](docs/images/projects-attachments.webp)

</details>

<details>
<summary>Lists, cards, boards, Gantt, calendar and table · 6 screenshots</summary>

**List**

Filter by status and search names, goals or categories to compare project progress.

![List](docs/images/projects-list.webp)

**Cards**

Compare goals, dates and progress side by side, then open a card or its action menu.

![Cards](docs/images/projects-cards.webp)

**Board**

Group projects by status or category and drag cards across columns to update them.

![Board](docs/images/projects-board.webp)

**Gantt chart**

Spot overlapping delivery periods and overdue projects across a week, month or quarter.

![Gantt chart](docs/images/projects-gantt.webp)

**Project calendar**

Check project starts, deadlines and milestones by date or use the task calendar to see other activities alongside them.

![Project calendar](docs/images/projects-calendar.webp)

**Table**

Sort by date or progress and edit categories and status directly in the table.

![Table](docs/images/projects-table.webp)

</details>

<details>
<summary>Category tree, organization and narrow windows · 5 screenshots</summary>

**Category tree**

Expand nested categories and inspect a project's milestones and tasks while search keeps matching branches in context.

![Category tree](docs/images/projects-tree.webp)

**Category management**

Rename, recolor, nest, reorder, disable or delete categories using drag and drop or keyboard controls.

![Category management](docs/images/projects-categories.webp)

**Context menu**

Right-click to recategorize a project, update its status or add a task or milestone.

![Context menu](docs/images/projects-menu.webp)

**Narrow screens**

Browse status and category filters at the top and switch views below the search field.

<a href="docs/images/projects-mobile.webp"><img src="docs/images/projects-mobile.webp" width="320" alt="Narrow screens"></a>

**Compact directory**

Tap the current project's name to expand the directory and switch projects.

<a href="docs/images/projects-mobile-tree.webp"><img src="docs/images/projects-mobile-tree.webp" width="320" alt="Compact directory"></a>

</details>

[↑ Feature index](#tour)

<a name="tour-calendar"></a>

## Calendar and scheduling

Open Calendar inside Tasks to find gaps and assign unscheduled work. [Automatic reminders](docs/mac-app.md#自动提醒) vary by activity. [Build a schedule locally](docs/mac-app.md#日历与待办排期) or ask your configured model for a proposal, then review each block before adding it.

**Month view**

Check each day's workload, inspect the selected day's agenda and open its journal or double-click a date for the timeline.

![Month view](docs/images/calendar-month.webp)

<details>
<summary>Layers, week, day and agenda · 4 screenshots</summary>

**Seven calendar layers**

Toggle tasks, time blocks, project milestones, study, birthdays, meetings and scheduled jobs without changing the underlying records.

![Seven calendar layers](docs/images/calendar-layers.webp)

**Week view**

Compare Monday through Sunday without counting a task's reminders and deadline as extra work.

![Week view](docs/images/calendar-week.webp)

**Day timeline**

Choose a future half-hour slot to prefill a task's date and time or reserve the slot as a time block.

![Day timeline](docs/images/calendar-day.webp)

**Agenda**

Scan 21 days from the selected date and open any day's timeline.

![Agenda](docs/images/calendar-agenda.webp)

</details>

<details>
<summary>Backlog, availability, blocks and conflicts · 5 screenshots</summary>

**Unscheduled work**

Drop tasks onto a date or choose one manually to move linked blocks while keeping deadlines and manual reminders intact.

![Unscheduled work](docs/images/calendar-queue.webp)

**Seven-day availability**

See gaps between meetings and time blocks, with overlapping reservations counted once, then click a gap to use it.

![Seven-day availability](docs/images/calendar-capacity.webp)

**Working hours**

Define the workday, lunch break, default task duration and how holidays affect scheduling.

![Working hours](docs/images/calendar-hours.webp)

**Time blocks**

Reserve time independently or link a task for the same day, with standalone reminders one hour and ten minutes in advance.

![Time blocks](docs/images/calendar-block.webp)

**Conflicts**

Review the overlapping interval before moving the new booking or explicitly allowing both reservations.

![Conflicts](docs/images/calendar-conflict.webp)

</details>

<details>
<summary>AI and local scheduling, previews and undo · 4 screenshots</summary>

**Scheduling preferences**

Pick up to 30 tasks over 1–14 days and describe your preferences for AI scheduling or choose local processing.

![Scheduling preferences](docs/images/calendar-choose.webp)

**Review AI suggestions**

Inspect the proposed times and reasons and uncheck unwanted blocks before confirming, as shown with a demo model.

![Review AI suggestions](docs/images/calendar-preview.webp)

**Local scheduling**

Use available time and task estimates without a model and review any tasks that could not fit.

![Local scheduling](docs/images/calendar-local.webp)

**Apply and undo**

Check the newly added time blocks on the calendar and undo the batch from the banner.

![Apply and undo](docs/images/calendar-applied.webp)

</details>

<details>
<summary>Birthdays, greeting tasks and narrow screens · 3 screenshots</summary>

**Birthdays**

Open a contact from the day's agenda or click the gift icon to draft a birthday greeting task.

![Birthdays](docs/images/calendar-birthday.webp)

**Greeting task**

Confirm the suggested title and date while keeping the contact's existing reminders to avoid duplicate notifications.

![Greeting task](docs/images/calendar-wish.webp)

**Narrow screens**

Switch dates, check unscheduled work and filter calendar layers in a compact browser window.

<a href="docs/images/calendar-mobile.webp"><img src="docs/images/calendar-mobile.webp" width="320" alt="Narrow screens"></a>

</details>

[↑ Feature index](#tour)

<a name="tour-notify"></a>

## Reminders and notification channels

Keep personal alerts on the Mac and route work reminders to a team. Select several accounts per scenario and override them on one task or job. Reminders require the local service and notification permissions even when the browser is closed.

| Item | Default reminders |
| --- | --- |
| Standard task | 24 hours and 15 minutes before |
| Standard daily or workday recurrence | 15 minutes before |
| Meeting, interview or appointment tasks and standalone time blocks | 1 hour and 10 minutes before |
| Tasks linked to a learning plan | 30 minutes and 5 minutes before |
| Projects and milestones | 09:00 three days and one day before the deadline |
| Birthdays | 08:00 seven days and one day before |

A Friday 15:00 task triggers Thursday 15:00 and Friday 14:45 alerts. A date-only task uses 18:00 on its due date or, if there is no deadline, 09:00 on its planned date. Undated items have no automatic alerts. You can turn them off per item and keep manual reminders. [Timing and deduplication rules](docs/mac-app.md#自动提醒).

**Check upcoming alerts**

Today shows the next alert per item. Inspect the full timeline for later alerts. Rescheduling recalculates automatic alerts. Completion, cancellation and deletion stop them.

![Check upcoming alerts](docs/images/home-remind.webp)

<details>
<summary>Accounts, routing, quiet hours and delivery logs · 5 screenshots</summary>

**Separate work and personal accounts**

Label destinations, link a contact and test or disable each account independently.

![Separate work and personal accounts](docs/images/notify-accounts.webp)

**Pick a destination**

Use macOS, WeChat push, WeCom, Feishu, DingTalk, SMTP, Bark, Telegram, Slack, Discord or a custom webhook. External services receive alert content.

![Pick a destination](docs/images/notify-add.webp)

**Route by scenario**

Set different destinations for tasks, birthdays, focus, revision and scheduled jobs. Mute or test one scenario at a time.

![Route by scenario](docs/images/notify-rules.webp)

**Quiet hours**

Set a quiet window in Beijing time and allow selected channels to bypass it.

![Quiet hours](docs/images/notify-quiet.webp)

**Inspect delivery logs**

Filter sent, failed and suppressed deliveries. Check the destination, time, latency and scenario.

![Inspect delivery logs](docs/images/notify-log.webp)

</details>

[↑ Feature index](#tour)

<a name="tour-writing"></a>

## Notes · Writing and reading

Open Notes under More, or press ⌘N on Mac. The first line can name the note, and edits save automatically. Try planning a reading group with the [sample library](docs/notes-example/).

**File tree, tabs and outline**

Open a folder, pin frequently used notes and navigate headings or check off items from the outline.

![File tree, tabs and outline](docs/images/notes-editor.webp)

<details>
<summary>Preview, insertion, side-by-side writing, templates and journals · 5 screenshots</summary>

**Markdown and preview**

Compare the source with rendered links, checklists, tables and callouts, or press ⌘E to toggle preview.

![Markdown and preview](docs/images/notes-split.webp)

**Insert menu**

Type `/` on a blank line to insert a heading, table or code block, or select text to format it or split it into another note.

![Insert menu](docs/images/notes-insert.webp)

**Two notes side by side**

Keep the venue reply beside the plan and edit either note independently, or use focus mode to hide distractions.

![Two notes side by side](docs/images/notes-pair.webp)

**Templates and folders**

Use a built-in template or save one with title, date and time placeholders in the templates folder.

![Templates and folders](docs/images/notes-template.webp)

**Daily review**

Preview completed tasks, meetings, focus sessions and quick notes, then select what to write into the journal.

![Daily review](docs/images/notes-diary.webp)

</details>

<details>
<summary>Narrow-screen browsing and reading · 2 screenshots</summary>

**Narrow file browser**

Browse folders or switch to list summaries and look for the lock on private notes.

<a href="docs/images/notes-mobile-tree.webp"><img src="docs/images/notes-mobile-tree.webp" width="320" alt="Narrow file browser"></a>

**Single-column reading**

Read the full note in a narrow window and open the outline, backlinks or assistant on demand.

<a href="docs/images/notes-mobile.webp"><img src="docs/images/notes-mobile.webp" width="320" alt="Single-column reading"></a>

</details>

[↑ Feature index](#tour)

<a name="tour-links"></a>

## Notes · Links and actions

The reading group needs to confirm the room and finish the host’s script. Link one checklist item to an existing task and turn the other into a new task in one pass.

**Backlinks and sources**

Type `[[` to complete a title or alias, jump to a heading with `[[note#heading]]`, or follow a backlink to its source.

![Backlinks and sources](docs/images/notes-links.webp)

<details>
<summary>Graph, quotes, records, tasks and study cards · 5 screenshots</summary>

**Local graph and mentions**

Explore direct neighbors and look for other notes that mention the title or an alias without linking it.

![Local graph and mentions](docs/images/notes-graph.webp)

**Block references and snapshots**

Copy a paragraph link, embed a live reference or freeze the current text with its source.

![Block references and snapshots](docs/images/notes-quote.webp)

**Link work records**

Type `@` to connect projects, contacts, study plans, meetings, tasks or chats without changing access.

![Link work records](docs/images/notes-relations.webp)

**Batch task linking**

Link up to 50 lines to new or existing tasks and sync completion both ways while keeping the wording independent.

![Batch task linking](docs/images/notes-tasks.webp)

**Selection to review card**

Send a passage and its source link to Learning, add a question and choose a plan.

![Selection to review card](docs/images/notes-card.webp)

</details>

[↑ Feature index](#tour)

<a name="tour-collections"></a>

## Notes · Search, organization and collections

Track ten editorial ideas for a kite exhibition. Move them through production, plan publication dates and embed a filtered list in the project. Every view shares the same notes and properties.

**Production board**

Group by status or single choice, then drag cards or use their menus to change stages.

![Production board](docs/images/notes-board.webp)

<details>
<summary>Properties, tables, galleries, calendars and embeds · 5 screenshots</summary>

**Properties**

Start from a preset or define reusable text, date, status, choice, URL and record fields.

![Properties](docs/images/notes-attributes.webp)

**Table**

Sort by publication date, compare platforms and projects, and click a cell to edit properties.

![Table](docs/images/notes-table.webp)

**Gallery**

Scan cards with summaries, reading excerpts or prompt outputs.

![Gallery](docs/images/notes-gallery.webp)

**Editorial calendar**

Pick a date property to plan the month and create a separate task if you need a reminder.

![Editorial calendar](docs/images/notes-calendar.webp)

**Saved lists in projects**

Save a filtered view locally and show matching titles in a project without duplicating the notes.

![Saved lists in projects](docs/images/notes-collection-list.webp)

</details>

<details>
<summary>Quick open, filters, bulk edits, merging and review · 5 screenshots</summary>

**Quick switcher**

Press ⌘O to search titles, aliases, paths or pinyin initials such as `hdcb` for 活动筹备.

![Quick switcher](docs/images/notes-quick.webp)

**Saved filters**

Combine recent edits, folders, tags, attachments and unfinished checklists, then save the search.

![Saved filters](docs/images/notes-filter.webp)

**Batch organization**

Select notes with ⌘ or ⇧ to move, tag or archive them and undo the change if needed.

![Batch organization](docs/images/notes-batch.webp)

**Merge preview**

Preview the combined text while retaining the original note’s history, links, attributes and record associations.

<a href="docs/images/notes-merge.webp"><img src="docs/images/notes-merge.webp" width="320" alt="Merge preview"></a>

**Review queue**

Limit a session to selected notes and defer items to a chosen day without adding tasks to Today.

![Review queue](docs/images/notes-review.webp)

</details>

[↑ Feature index](#tour)

<a name="tour-vault"></a>

## Notes · Access, migration and recovery

Open only the notes you want to share. Note permissions control built-in access and cannot restrict programs with independent file or database access. See the [notes guide](docs/notes.md).

Handwritten notes allow explicit lookup by default. Imports, quick notes and clippings start private. External MCP clients need separate permission.

**Per-note access**

Filter by folder or title to grant or revoke access in bulk. Imports, quick captures and new clips start private.

![Per-note access](docs/images/notes-access.webp)

<details>
<summary>Library settings, import, attachments, versions and export · 5 screenshots</summary>

**Library controls**

Set defaults for new notes or disable assistant and MCP access library-wide without losing individual choices.

![Library controls](docs/images/notes-settings.webp)

**Import preview**

Review duplicates and skipped files before copying Markdown, an Obsidian folder or a ZIP into the library.

![Import preview](docs/images/notes-import.webp)

**Attachments and references**

Find which notes use a file, preview supported media or extract text from a scanned page locally.

![Attachments and references](docs/images/notes-assets.webp)

**History and recovery**

Compare or restore up to 60 versions per note, reconcile conflicting edits or recover deleted notes from the notes trash.

![History and recovery](docs/images/notes-history.webp)

**Export and backup**

Export Markdown or PDF, or download a ZIP including active private notes and attachments. Use a database backup for history and permissions.

![Export and backup](docs/images/notes-export.webp)

</details>

[↑ Feature index](#tour)

<a name="tour-learn"></a>

## Learning plans and spaced repetition

Follow a kite-making project from choosing bamboo to the first test flight. Each stage has tasks and study logs. SoulStack suggests what to try next from local progress data, and you can pause, resume or finish a plan.

**Learning dashboard**

Check due cards, focus time, active plans and 16 weeks of study activity, then search plans by goal or status.

![Learning dashboard](docs/images/learn-overview.webp)

<details>
<summary>Templates, stages, AI planning, resources and blockers · 6 screenshots</summary>

**Plan templates**

Start from scratch or choose a skill, reading, exam or language template and set a date range, weekly minutes and study days.

![Plan templates](docs/images/learn-template.webp)

**Stages and tasks**

Reorder stages, attach materials and schedule recurring tasks that also appear in Today and Tasks.

![Stages and tasks](docs/images/learn-roadmap.webp)

**Plan in chat**

Describe a goal, a stage and a first exercise, then review and approve the linked proposals together.

![Plan in chat](docs/images/learn-ai.webp)

**Materials and progress**

Track books, courses, videos, articles, papers and local files by page or lesson, link a recommender and turn progress into a study log.

![Materials and progress](docs/images/learn-resources.webp)

**Questions into cards**

Choose a contact to ask or take a question to chat, then save your answer as a review card.

![Questions into cards](docs/images/learn-blocker.webp)

**Completion check**

If tasks remain or there is no record of progress, add a log, go back or confirm completion.

![Completion check](docs/images/learn-guard.webp)

</details>

<details>
<summary>Evidence, reflection and progress against plan · 3 screenshots</summary>

**Study log**

Record when and how long you studied, include links and files, and use the Feynman template to explain what you learned.

![Study log](docs/images/learn-editor.webp)

**Evidence and reflections**

Filter logs by stage or type to compare your work with your reflections at the time.

![Evidence and reflections](docs/images/learn-entries.webp)

**Schedule review**

Compare actual completion dates with the original plan and see how early or late each stage finished.

![Schedule review](docs/images/learn-compare.webp)

</details>

<details>
<summary>Flashcards, intervals, reminders and heatmap · 5 screenshots</summary>

**Card library**

Filter by concept, teach-back question or mistake, and edit, suspend or resume individual cards.

![Card library](docs/images/learn-cards.webp)

**Review intervals**

Choose adaptive SM-2 or a custom fixed schedule, which defaults to 1, 2, 4, 7, 15 and 30 days.

![Review intervals](docs/images/learn-interval.webp)

**Keyboard review**

Press Space to reveal an answer and 1–4 to grade recall, with a preview of the next interval and the week ahead.

![Keyboard review](docs/images/learn-review.webp)

**Daily reminders**

Choose a time for review alerts and see the distribution of scheduling methods across your cards. Alerts are skipped when no cards are due.

![Daily reminders](docs/images/learn-reminders.webp)

**Daily activity**

Select a date to inspect logs, focus time and reviews, alongside streaks and 30-day recall accuracy.

![Daily activity](docs/images/learn-heatmap.webp)

</details>

[↑ Feature index](#tour)

<a name="tour-focus"></a>

## Focus sessions and offline audio

Start from Today, a task or a study plan. The timer persists locally and blocks other SoulStack pages and global search during a session. With the background service running and notifications enabled, Pomodoro alerts can reach you after the page closes. See [audio sources](docs/focus-music.md).

**Full-screen focus**

Pause, resume, change music or finish the session. Confirming cancellation discards the time.

![Full-screen focus](docs/images/focus-timer.webp)

<details>
<summary>Pomodoro and stopwatch · 2 screenshots</summary>

**Pomodoro presets**

Choose 25/5, 45/10 or 50/10, customize breaks and rounds, and link a plan, stage or task.

![Pomodoro presets](docs/images/focus-launch.webp)

**Open-ended timer**

Start at zero when you do not know how long a task will take, then check the time you spent.

![Open-ended timer](docs/images/focus-stopwatch.webp)

</details>

<details>
<summary>Offline audio, ambience, mixing, breaks and logging · 5 screenshots</summary>

**Offline library**

Browse 90 tracks, listen to 25-second previews, mark favorites and choose sequential, shuffled, looping or favorites playback.

![Offline library](docs/images/focus-library.webp)

**Ambient sounds**

Play any of 40 locally generated sounds on its own or with music, from rain to forest sounds and white noise.

![Ambient sounds](docs/images/focus-ambience.webp)

**Two-channel mixing**

Start with one of 12 mixes and adjust music and ambience independently. Audio mutes during meeting recordings and voice calls.

![Two-channel mixing](docs/images/focus-mix.webp)

**Breaks**

Take a short or long break, skip to the next round or keep your music playing during breaks.

![Breaks](docs/images/focus-break.webp)

**Log a session**

Keep the elapsed time or save results, reflections and files to a study plan. You still decide when to complete the linked task.

![Log a session](docs/images/focus-settle.webp)

</details>

[↑ Feature index](#tour)

<a name="tour-people"></a>

## Contacts, relationship graph and birthdays

Keep namesakes separate and connect speakers, recommenders and mentors to the same profiles. Manual edits work without AI. When asking the assistant about a contact, specify the person and field.

**Relationship graph**

Pick a central person, filter by relationship, open profiles or edit an edge. Each page shows up to six direct contacts without inferring links between them.

![Relationship graph](docs/images/people-graph.webp)

<details>
<summary>Profiles, custom fields and relationships · 5 screenshots</summary>

**Find a person**

Start a contact with a name alone and search by name, organization, contact details or custom fields.

![Find a person](docs/images/people-list.webp)

**Contact profile**

Copy contact details, review notes and birthday settings, or follow a relationship to another profile.

![Contact profile](docs/images/people-profile.webp)

**Custom fields**

Define nine field types including dates and multiple choice, manage options and check usage before removal.

![Custom fields](docs/images/people-fields.webp)

**Add relationships in bulk**

Select several contacts, preview each link and save the batch together. A duplicate or invalid entry cancels the whole batch.

![Add relationships in bulk](docs/images/people-batch.webp)

**Relationship types**

Create, rename, disable or restore labels shared across profiles, filters and the graph.

![Relationship types](docs/images/people-types.webp)

</details>

<details>
<summary>Birthdays, lunar dates and reminders · 3 screenshots</summary>

**Upcoming birthdays**

See the next 30 days, missing dates and upcoming alerts, or create a birthday greeting task in the calendar.

![Upcoming birthdays](docs/images/people-birthdays.webp)

**Lunar birthdays**

Enter a Gregorian or Chinese lunar birthday with an optional year, including leap months, and set individual reminders.

![Lunar birthdays](docs/images/people-personal.webp)

**Default birthday alerts**

Reminders default to 08:00 Beijing time seven days and one day in advance, and changing defaults preserves individual overrides.

![Default birthday alerts](docs/images/people-alert.webp)

</details>

[↑ Feature index](#tour)

<a name="tour-extensions"></a>

## Extensions and custom workspaces

Open the extension center to install the four modules shown below. You can also define a tracker such as a merchandise catalog for the kite exhibition. Entries marked as planned are unavailable.

**Install what you use**

Filter by industry, inspect data handling, pin a shortcut and review what to keep when uninstalling.

![Install what you use](docs/images/extensions-catalog.webp)

<details>
<summary>Manual and AI-assisted creation · 2 screenshots</summary>

**Design a collection**

Set the name, icon, category and default view. Add text, notes, numbers, currency, choices, dates, URLs, switches, ratings or tags.

![Design a collection](docs/images/ext-custom.webp)

**Review an AI design**

Describe what to track and inspect the proposed fields, choices, calculations and installation before approval.

![Review an AI design](docs/images/ext-design.webp)

</details>

<details>
<summary>Table, board, cards and schema · 4 screenshots</summary>

**Summarize records**

Track projected sales, return on ad spend and review dates. Inspect totals, averages and proportions, then search, filter or export CSV.

![Summarize records](docs/images/ext-table.webp)

**Group a board**

Use a choice field to compare products in screening, trials and promotion.

![Group a board](docs/images/ext-board.webp)

**Compare cards**

Switch to cards to compare item details and review dates.

![Compare cards](docs/images/ext-cards.webp)

**Refine a schema**

Edit choices, units and aggregates or continue refining the tracker in chat.

![Refine a schema](docs/images/ext-fields.webp)

</details>

[↑ Feature index](#tour)

<a name="tour-db"></a>

## Data Studio

Install Data Studio for read-only exploration of the local SoulStack database or to work with your own relational databases. Inspect schemas and plans before running SQL.

**Join tasks and projects**

Use dialect completion, multiple consoles, selection execution, cancellation, formatting, history and saved queries. Turn follow-ups into tasks.

![Join tasks and projects](docs/images/db-query.webp)

<details>
<summary>Connections, schema and data grid · 3 screenshots</summary>

**Connect a source**

Use PostgreSQL, MySQL or MariaDB, SQL Server or SQLite. Label the environment, test connectivity and review read-only protection.

![Connect a source](docs/images/db-connection.webp)

**Inspect a schema**

Filter the object tree and check column types, constraints and DDL.

![Inspect a schema](docs/images/db-schema.webp)

**Browse rows**

Filter, refresh, page and export. Writable connections support staged edits and SQL previews. This example is read-only.

![Browse rows](docs/images/db-grid.webp)

</details>

<details>
<summary>Query plans, ER diagrams and AI SQL · 3 screenshots</summary>

**Read a query plan**

Inspect scans, sorts, joins, estimated rows and costs.

![Read a query plan](docs/images/db-plan.webp)

**Explore relations**

Follow references in the ER diagram and open a table for details.

![Explore relations](docs/images/db-er.webp)

**Ask the SQL assistant**

Generate, explain or diagnose SQL and analyze plans. Check the schema and prompt you share. Generated SQL goes to the editor for review before execution.

![Ask the SQL assistant](docs/images/db-ai.webp)

</details>

[↑ Feature index](#tour)

<a name="tour-stars"></a>

## GitHub Stars

Turn starred repositories into a searchable reading list. Organize by category, tag and usage status, then export an Awesome List in Markdown.

**Categorize a collection**

Filter by language, category and tags. Move repositories in bulk or request AI categories and short Chinese summaries.

![Categorize a collection](docs/images/stars-catalog.webp)

<details>
<summary>Sync settings and repository details · 2 screenshots</summary>

**Import stars**

Sync public stars by username, select a limit or add one URL. Private repositories require suitable credentials.

![Import stars](docs/images/stars-sync.webp)

**Read and annotate**

Open the README and add ratings, notes, tags and adoption status for later evaluation.

![Read and annotate](docs/images/stars-detail.webp)

</details>

[↑ Feature index](#tour)

<a name="tour-media"></a>

## Media downloads and archives

Check and install optional download components. Use yt-dlp and FFmpeg for media or gallery-dl for collections. Download only authorized material. See the [media guide](docs/media-downloads.md) for site and sign-in limits.

**Inspect formats**

Check resolution, codec, frame rate and audio tracks. Choose a quality cap, container or audio-only output.

![Inspect formats](docs/images/media-video.webp)

<details>
<summary>Clips, subtitles, live streams, archives and queue · 4 screenshots</summary>

**Clip and subtitle**

Set a range, precision, subtitle language and format. Include captions, cover art, chapters or metadata as available.

![Clip and subtitle](docs/images/media-clip.webp)

**Record a live stream**

Start a live recording and finish it from the queue. Available options depend on the source.

![Record a live stream](docs/images/media-live.webp)

**Archive collections**

Filter by author, date, dimensions or type. Configure timeline, replies, quotes and media, then name folders, deduplicate and package ZIP or CBZ archives.

![Archive collections](docs/images/media-archive.webp)

**Inspect the queue**

Review files, logs and destinations. Reuse settings, sync updates or resume supported sources from a cursor.

![Inspect the queue](docs/images/media-queue.webp)

</details>

[↑ Feature index](#tour)

<a name="tour-personal"></a>

## Navigation, themes and sound

Right-click the top bar or open More to customize it. Use Back and Forward, ⌘[ and ⌘] or Mac trackpad gestures. The wallpaper stays in place during page swipes. See the [desktop guide](docs/mac-app.md).

**Make a shortcut yours**

Pin Notes, rename the shortcut and choose a bookmark icon. The underlying module keeps its name.

![Make a shortcut yours](docs/images/home-dock-edit.webp)

<details>
<summary>Pinned destinations and compact mode · 2 screenshots</summary>

**Pin and reorder**

Pin up to eight destinations. Drag to reorder, switch with ⌘1 through ⌘8 or restore defaults. Open Calendar inside Tasks.

![Pin and reorder](docs/images/home-dock.webp)

**Compact mode**

Switch to icons to save space. More retains overflow items and the top-right control toggles full screen.

![Compact mode](docs/images/home-compact.webp)

</details>

<details>
<summary>Scenes, clock faces and sound · 4 screenshots</summary>

**Scenes and glass effects**

Select a scene and adjust motion, transparency and blur. Reduced motion settings are respected.

![Scenes and glass effects](docs/images/home-theme.webp)

**Ink landscape and dial**

Match the clock to the scene or choose one of four clock faces independently.

![Ink landscape and dial](docs/images/home-dark.webp)

**Twilight and orbit**

Review tasks and reminders or capture new ideas against a night scene.

![Twilight and orbit](docs/images/home-orbit.webp)

**Tune sound cues**

Preview clicks, tasks, focus, reminders and the clock. Choose hourly, ticking or silent. Web sounds pause during recording and calls.

![Tune sound cues](docs/images/home-sounds.webp)

</details>

[↑ Feature index](#tour)

<a name="tour-mac"></a>

## Mac menu bar capture

With the menu bar helper running, press ⌥⇧Space from another app. Check off tasks, review pending proposals, launch 25 minutes of focus or jump to Today, Calendar, Notes or Voice.

**Capture a task**

Type a title, select today, tomorrow or no date and press Return.

![Capture a task](docs/images/quick-todo.webp)

<details>
<summary>Chat, private notes and helper settings · 3 screenshots</summary>

**Ask the assistant**

Type or paste a natural-language request and open pending approvals to review proposed changes.

![Ask the assistant](docs/images/quick-chat.webp)

**Private quick notes**

Capture text privately or append it to the last note. The desktop app also accepts clippings from Services and the clipboard.

![Private quick notes](docs/images/quick-note.webp)

**Manage the helper**

Check status and copy commands to start once, run at login or uninstall. Change shortcuts and feedback sounds from the menu bar.

![Manage the helper](docs/images/tools-quick.webp)

</details>

[↑ Feature index](#tour)

<a name="tour-records"></a>

## History and trash

Find out why an alert moved to the evening and inspect its earlier value. Undo depends on the current record. Review the consequences before permanently removing anything from Trash.

**Inspect a change**

The receipt compares the 9 am and 8 pm reminders and shows whether undo is still available.

![Inspect a change](docs/images/data-receipt.webp)

<details>
<summary>Timeline, recovery and deletion checks · 3 screenshots</summary>

**Review a timeline**

Open an entry to trace manual edits, AI changes and related approvals.

![Review a timeline](docs/images/data-history.webp)

**Restore a record**

Restoring a task reschedules valid future alerts. Trashing a project leaves linked tasks intact.

![Restore a record](docs/images/data-trash.webp)

**Review permanent removal**

Check affected attachments and relationships. Permanent deletion cannot be undone. Original chats, approvals and receipts remain separate.

![Review permanent removal](docs/images/data-purge.webp)

</details>

[↑ Feature index](#tour)

<a name="tour-tools"></a>

## Backups, exports and workdays

Use Data and Tools for backups, calendar export and workday rules. Keep a full backup before migration and protect files containing private notes or audio.

**Export your data**

Choose JSON, Markdown, task or contact CSV, or ICS. The separate notebook ZIP includes private notes and attachments. Use backups for full history and permissions.

![Export your data](docs/images/tools-export.webp)

<details>
<summary>Backups, restore and workday overrides · 3 screenshots</summary>

**Schedule backups**

Back up now or set a daily or weekly time, retention, destination and audio policy. Rotation preserves manual and pre-restore snapshots.

![Schedule backups](docs/images/tools-backups.webp)

**Restore safely**

Verify the archive name. Restore validates in a separate database and takes a snapshot first. Assistants return to read-only mode and approvals to manual.

![Restore safely](docs/images/tools-restore.webp)

**Adjust working days**

Chinese public holidays and make-up workdays inform recurring tasks, planning, schedules and observations. Override individual dates as needed.

![Adjust working days](docs/images/tools-holidays.webp)

</details>

[↑ Feature index](#tour)

## Run from source

This single-user macOS source preview uses Simplified Chinese for most of the interface and Beijing time (Asia/Shanghai) for scheduling and reminders.

Use macOS 14.5 or newer, Xcode Command Line Tools, Node.js 24 with npm, and PostgreSQL 17. Install [Postgres.app](https://postgresapp.com/) with version 17 or use `brew install postgresql@17`. There is no need to start a global database server. The source includes offline audio and a screenshot gallery.

```sh
git clone --depth 1 https://github.com/cxliminal/SoulStack.git
cd SoulStack
npm ci
npm run setup
npm start
```

Open [127.0.0.1:4761](http://127.0.0.1:4761). The first setup initializes a private database cluster and compiles the native helpers. If needed, set `SOULSTACK_PG_BIN` to the absolute path of your PostgreSQL 17 bin directory and verify the version with `"$SOULSTACK_PG_BIN/pg_ctl" --version`.

Open More → Model settings (更多 → 模型设置) to [connect a local CLI](#connect), then try the [book club example](#example).

Press Ctrl+C to stop the foreground service. Run `bash scripts/db.sh stop` when no other instance needs the database. For a login service, stop the foreground process first, then run `npm run service -- install`. Remove the login service with `npm run service -- uninstall`. This leaves your data in place.

For the desktop app, use a standalone Node.js 24 installation and Postgres.app 17. After `npm ci`, check the directory, build and open the app.

```sh
ls /Applications/Postgres.app/Contents/Versions/17
npm run mac:build
open .local/desktop/SoulStack.app
```

This creates a locally signed, unnotarized build. The desktop app reuses an existing local service when available.

You can skip `npm run mac:test` for everyday installation and use. This developer check launches a separate SoulStackQA app with simulated location and weather. The script checks the signature before reusing the same build. macOS may show “Verifying SoulStackQA” on first use, after a rebuild or after the cache is cleared.

## Privacy and scope

Personal data defaults to `~/.local/share/soulstack/`. The service is for a single user on a trusted Mac. Keep it on loopback. Back up before upgrades and keep backups private.

You can also manage tasks, notes and projects manually without a model account. Imported notes and quick captures start private. New handwritten notes allow explicit lookup by default. Review access in the notebook before connecting an assistant. Online models may receive prompts, relevant records, authorized notes and attachments. Native CLI tools and MCP servers have separate permissions. Review automatic approvals and external notification destinations before enabling them.

See [contribution and test instructions](CONTRIBUTING.md), [performance benchmarks and browser checks](docs/performance.md), [community guidelines](CODE_OF_CONDUCT.md) and [private reporting](SECURITY.md).

Original code is available under the [MIT License](LICENSE). See [third-party notices](THIRD_PARTY_NOTICES.md) for music, samples, fonts, icons and build dependencies.
