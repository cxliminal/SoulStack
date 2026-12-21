# SoulStack

[中文](README.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)

A local-first workspace for macOS that connects your tasks, project plans, Markdown notes and optional AI assistants. The current interface is in Simplified Chinese. Dates, calendars and reminders use Beijing time (Asia/Shanghai).

![The Today view with a weekly calendar, reminders, tasks and quick capture](docs/images/today.png)

## A workflow to try

1. Import the [sample book club](docs/notes-example) into Notes. Open 活动筹备, follow a link to the venue's reply, then turn a checklist item into a task.
2. Reserve a time in the task calendar. Standard tasks get reminders one day and 15 minutes ahead. Rescheduling updates automatic reminders. You can disable them per task and keep manual reminders.
3. Work from Today, start a focus session, and capture ideas as private notes. The focus library plays offline.
4. If you connect a model CLI, choose which notes the assistant can read. Review proposed record changes individually or set approval preferences by module.

[See the calendar](docs/images/calendar.png) · [Chinese user guide](docs/guide.md) · [Note access](docs/notes.md) · [Assistant modes](docs/agent-modes.md)

## Run from source

Use macOS 14.5 or newer, Xcode Command Line Tools, Node.js 24 with npm, and PostgreSQL 17. Install [Postgres.app](https://postgresapp.com/) with version 17 or use `brew install postgresql@17`. There is no need to start a global database server. The source includes roughly 162 MiB of offline audio.

```sh
git clone --depth 1 https://github.com/cxliminal/SoulStack.git
cd SoulStack
npm ci
npm run setup
npm start
```

Open [127.0.0.1:4761](http://127.0.0.1:4761). The first setup initializes a private database cluster and compiles the native helpers. If needed, set `SOULSTACK_PG_BIN` to the absolute path of your PostgreSQL 17 bin directory. Check discovery with `bash scripts/db.sh --print-bin`.

Press Ctrl+C to stop the foreground service. Run `bash scripts/db.sh stop` when no other instance needs the database. For a login service, stop the foreground process first, then run `npm run service -- install`. Remove the login service with `npm run service -- uninstall`. This leaves your data in place.

For the desktop application, use an official standalone Node.js 24 installation and Postgres.app with `/Applications/Postgres.app/Contents/Versions/17`. After `npm ci`, run `npm run mac:build` and `open .local/desktop/SoulStack.app`. This creates a locally signed, unnotarized build. The desktop app reuses an existing local service when available.

## Privacy and scope

Personal data defaults to `~/.local/share/soulstack/`. The service is for a single user on a trusted Mac. Keep it on loopback. Back up before upgrades and keep backups private.

The core planner and notebook work without a model account. Imported notes and quick captures start private. New handwritten notes allow explicit lookup by default. Review access in the notebook before connecting an assistant. Online models may receive prompts, relevant records, authorized notes and attachments. Native CLI tools and MCP servers have separate permissions. Review automatic approvals and external notification destinations before enabling them.

See [contribution and test instructions](CONTRIBUTING.md), [community guidelines](CODE_OF_CONDUCT.md) and [private reporting](SECURITY.md).

Original code is available under the [MIT License](LICENSE). See [third-party notices](THIRD_PARTY_NOTICES.md) for music, samples, fonts, icons and build dependencies.
