#!/bin/bash
# Run the complete local regression suite without rebuilding the running app,
# opening its database, sending user notifications or using a live AI model.
set -euo pipefail
cd "$(dirname "$0")/.."
repo="$PWD"
test -x node_modules/.bin/vite || { echo '请先运行 npm ci。' >&2; exit 1; }
umask 077
# Resolve read-only opt-in assets before switching SOUL_HOME and cwd. The
# transcript engine needs the paired decoder even for WAV meeting uploads.
if [[ -n "${SOULSTACK_TEST_FIXTURES:-}" ]]; then
  SOULSTACK_TEST_FIXTURES="$(cd "$SOULSTACK_TEST_FIXTURES" && pwd -P)"
  for wav in pause story four; do
    test -s "$SOULSTACK_TEST_FIXTURES/$wav.wav" || { echo "缺少语音样例 $wav.wav" >&2; exit 1; }
  done
  models="${SOULSTACK_SPEECH_DIR:-${SOUL_HOME:-$HOME/.local/share/soulstack}/speech-models/v1}"
  SOULSTACK_SPEECH_DIR="$(cd "$models" && pwd -P)"
  decoder="$(node --input-type=module -e '
    import { mediaTools } from "./server/media/tools.mjs"
    console.log((await mediaTools()).ffmpegDir || "")
  ')"
  test -n "$decoder" || { echo '语音验收需要 FFmpeg 和 FFprobe，请设置 SOULSTACK_FFMPEG_DIR。' >&2; exit 1; }
  export SOULSTACK_TEST_FIXTURES SOULSTACK_SPEECH_DIR
fi
# Use a short socket path even for a deeply nested checkout.
scratch="$(mktemp -d /tmp/soulstack-tests.XXXXXX)"
scratch="$(cd "$scratch" && pwd -P)"
export SOUL_HOME="$scratch/data"
export SOULSTACK_DEFAULT_WORKSPACE_DIR=''
export SOULSTACK_MEETING_AUDIO_DIR="$scratch/audio"
unset SOUL_STACK_URL SOULSTACK_TEST_NOTIFY LIVE_CODEX SOULSTACK_LIVE_ATTACHMENTS
unset SOULSTACK_BACKUP_DIR SOULSTACK_DBSTUDIO_KEY_FILE UI_ENGINE UI_EXECUTABLE
# Standalone checks may target a different bundle or export screenshots.
# Keep this run's inputs and captures in the disposable workspace.
unset MUSIC_PAIRED MUSIC_SHOTS PARITY_HISTORY PARITY_OUTPUT PARITY_PATH PLANNING_SCREENSHOTS SS_TEST_DIST
unset PGDATABASE PGPASSWORD PGSERVICE PGOPTIONS
cleanup() {
  if [[ -f "$SOUL_HOME/pg/postmaster.pid" ]]; then
    if ! bash "$scratch/app/scripts/db.sh" stop; then
      echo "临时数据库未能停止，保留目录 $scratch" >&2
      return 1
    fi
  fi
  cd "$repo"
  rm -rf "$scratch"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP

mkdir -p "$scratch/app" "$scratch/audio"
cp -Rp client server shared scripts native tests public package.json index.html vite.config.mjs "$scratch/app/"
ln -s "$repo/node_modules" "$scratch/app/node_modules"
cd "$scratch/app"
mkdir -p tmp .local
bash scripts/db.sh
bash native/build.sh
bash native/build-extract.sh
bash native/build-menubar.sh
bash native/build-voice-asr.sh
node_modules/.bin/vite build
node scripts/check-client-build.mjs

failed=()
if ! (
  if [[ -n "${SOULSTACK_TEST_FIXTURES:-}" ]]; then export SOULSTACK_FFMPEG_DIR="$decoder"; fi
  SS_TEST_DIST="$PWD/dist" node --test --test-concurrency=1 tests/*.test.mjs
); then
  failed+=(tests)
fi
# Opt-in audio fixtures belong to the real engine tests above. UI tests use
# their own audio devices and transcript fixtures under the isolated SOUL_HOME.
unset SOULSTACK_TEST_FIXTURES SOULSTACK_SPEECH_DIR
flows=(home home-widgets home-appearance today workspace-flow route-recovery mobile-app mobile-remote models agent-modes chat-start chat-parity navigation notes note-tree note-fullscreen note-live note-chat attachments task-attachments project-attachments chat-project-files thread-sidebar recurring
  learning-phase2 learning focus-audio focus-modes automations people relation-types typed-fields person-fields birthdays
  observations voice approval-settings batch-decisions proposal-feedback notifications sounds meetings meeting-history meeting-auto-summary project-meeting-sync meeting-recovery memory-v2 productivity planning task-calendar task-delay task-sort auto-reminders
  modules music-player music-paired media-downloads github-stars dbstudio project-views
  project-order note-workspace focus-review recording-stability scrollbars functional pages dawn orbit)
passed=0
for flow in "${flows[@]}"; do
  file="scripts/check-$flow.mjs"
  if [[ "$flow" == home ]]; then file=scripts/browser.mjs; fi
  echo "运行浏览器检查 $flow"
  paired=0
  if [[ "$flow" == music-paired ]]; then
    file=scripts/check-music-player.mjs
    paired=1
  fi
  if MUSIC_PAIRED="$paired" node "$file"; then
    passed=$((passed+1))
  else
    failed+=("$flow")
  fi
done
echo "浏览器检查通过 $passed / ${#flows[@]}"
if [[ ${#failed[@]} -ne 0 ]]; then
  echo "未通过的检查有 ${failed[*]}" >&2
  exit 1
fi
