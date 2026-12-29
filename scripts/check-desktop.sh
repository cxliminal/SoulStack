#!/bin/bash
# Reuse only the signed QA application. Each run gets independent ports,
# PostgreSQL clusters, audio, downloads and a nonpersistent WebKit store.
set -euo pipefail
umask 077
cd -P "$(dirname "$0")/.."
repo="$PWD"
unset NODE_PATH NODE_OPTIONS

# Keep the executable outside the checkout so missing packaged dependencies
# cannot be resolved from node_modules in the source tree. Serialize runs per
# checkout until the last QA process has exited, including on macOS 14.
checkout="$(printf '%s' "$repo" | shasum -a 256 | cut -c1-20)"
cacheRoot="$(getconf DARWIN_USER_CACHE_DIR)"
[[ "$cacheRoot" == /* && -d "$cacheRoot" ]]
cache="${cacheRoot%/}/local.soulstack.desktop.tests/$checkout"
mkdir -p "$cache"
[[ -O "$cache" && ! -L "$cache" && ! -L "$cache/qa.lock" ]]
cache="$(cd "$cache" && pwd -P)"
exec 9>>"$cache/qa.lock"
/usr/bin/perl -e 'flock(STDIN, 2) or die "flock: $!"' <&9

sourceApp="$repo/.local/desktop/SoulStack.app"
seal="$sourceApp/Contents/_CodeSignature/CodeResources"
sources=(
  index.html package.json package-lock.json vite.config.mjs docs/mac-app.md client public server shared
  native/desktop native/*.swift native/*.plist native/build*.sh native/build-sounds.mjs
  scripts/{db,desktop-start}.sh scripts/{package-desktop,client-assets,publish-client}.mjs
  scripts/folia-stage/{archive.mjs,release.zip}
)
if [[ ! -f "$seal" ]] || [[ -n "$(find "${sources[@]}" -type f ! -path 'native/desktop/Tests/*' \
       ! -name .DS_Store ! -path '*/__pycache__/*' -newer "$seal" -print -quit)" ]]; then
  bash native/build-desktop.sh
fi
codesign --verify --deep --strict "$sourceApp"
resources="$sourceApp/Contents/Resources"
notifier="$resources/runtime/native/build/Soul Stack.app/Contents"
icon="$(plutil -extract CFBundleIconFile raw "$sourceApp/Contents/Info.plist")"
[[ "$(plutil -extract CFBundleIconFile raw "$notifier/Info.plist")" == "$icon" ]]
cmp "$resources/$icon" "$notifier/Resources/$icon"

# The verified executable and resource seal identify the source build.
# Include everything added or compiled only for the QA variant as well.
inputs="$(
  {
    uname -m
    xcrun swiftc --version 2>&1
    xcrun --sdk macosx --show-sdk-build-version
    shasum -a 256 "$sourceApp"/Contents/{MacOS/SoulStack,Info.plist,_CodeSignature/CodeResources} \
      native/DesktopLinks.swift native/desktop/*.swift native/desktop/Tests/*.swift \
      tests/fixture.mjs scripts/check-desktop.{sh,mjs}
  } | shasum -a 256 | cut -d ' ' -f 1
)"
app="$cache/SoulStackQA.app"
stamp="$cache/build.sha256"
qa_fingerprint() {
  printf '%s\n' "$inputs"
  (cd "$1" && shasum -a 256 Contents/{MacOS/SoulStack,Info.plist,_CodeSignature/CodeResources})
}
qa_reusable() {
  [[ -d "$app" && ! -L "$app" && -O "$app" && -x "$app/Contents/MacOS/SoulStack" &&
     -f "$stamp" && ! -L "$stamp" && "$(cat "$stamp")" == "$(qa_fingerprint "$app")" ]] &&
    [[ "$(plutil -extract CFBundleIdentifier raw "$app/Contents/Info.plist")" == local.soulstack.desktop.tests ]] &&
    codesign --verify --deep --strict "$app"
}

prepare_qa() (
  local stage app runtime
  stage="$(mktemp -d "$cache/.build.XXXXXX")"
  trap 'rm -rf "$stage"' EXIT
  app="$stage/SoulStackQA.app"
  runtime="$app/Contents/Resources/runtime"
  ditto "$sourceApp" "$app"
  plutil -replace CFBundleIdentifier -string local.soulstack.desktop.tests "$app/Contents/Info.plist"
  plutil -remove CFBundleURLTypes "$app/Contents/Info.plist"
  xcrun swiftc -parse-as-library -D DESKTOP_TEST -target "$(uname -m)-apple-macosx14.5" \
     -framework WebKit -framework AppKit native/DesktopLinks.swift native/desktop/*.swift \
     native/desktop/Tests/*.swift -o "$app/Contents/MacOS/SoulStack"
  mkdir -p "$runtime/tests"
  cp tests/fixture.mjs "$runtime/tests/"
  cp scripts/check-desktop.mjs "$runtime/scripts/"
  cd "$runtime"
  # Change only the private clone's listening port. Workers and notification
  # checks stay disconnected from the user's accounts and Notification Center.
  "$runtime/bin/node" --input-type=module <<'JS'
import assert from 'node:assert/strict'
import { readFileSync,writeFileSync } from 'node:fs'
assert.ok(process.cwd().includes('/SoulStackQA.app/Contents/Resources/runtime'))
function replace(path,source,update){
  const text=readFileSync(path,'utf8')
  assert.ok(text.includes(source))
  writeFileSync(path,text.replace(source,update))
}
replace('server/index.mjs','const service = await startService(pool)',`
const port=Number(process.env.DESKTOP_TEST_PORT)
if(!Number.isInteger(port)||port<1024||port===4761)throw Error('需要临时端口')
const service = await startService(pool,{port,start:()=>()=>{}})`)
replace('server/service.mjs','appFor(pool, { workerControl })',"appFor(pool, {workerControl,permissions:async()=>({status:'granted'})})")
JS
  codesign --force --sign - "$app"
  codesign --verify --deep --strict "$app"
  cd "$repo"
  qa_fingerprint "$app" > "$stage/build.sha256"
  # Publish only a complete, verified bundle, never modify a running copy.
  if [[ -e "$cache/SoulStackQA.app" || -L "$cache/SoulStackQA.app" ]]; then
    [[ -d "$cache/SoulStackQA.app" && ! -L "$cache/SoulStackQA.app" && -O "$cache/SoulStackQA.app" ]]
    mv "$cache/SoulStackQA.app" "$stage/previous.app"
  fi
  if ! mv "$app" "$cache/SoulStackQA.app"; then
    [[ ! -d "$stage/previous.app" ]] || mv "$stage/previous.app" "$cache/SoulStackQA.app"
    exit 1
  fi
  mv "$stage/build.sha256" "$stamp"
)

if qa_reusable; then
  echo "复用已通过签名校验的 SoulStackQA"
else
  echo "正在准备独立验收副本 SoulStackQA，macOS 可能显示验证进度。"
  prepare_qa
fi

scratch="$(mktemp -d /tmp/soulstack-desktop.XXXXXX)"
scratch="$(cd "$scratch" && pwd -P)"
runtime="$app/Contents/Resources/runtime"
export SOULSTACK_PG_BIN="$runtime/pg/bin"
export SOULSTACK_DEFAULT_WORKSPACE_DIR=''
export SOULSTACK_MEETING_AUDIO_DIR="$scratch/audio"
unset SOUL_STACK_URL SOULSTACK_TEST_NOTIFY LIVE_CODEX SOULSTACK_LIVE_ATTACHMENTS
unset SOULSTACK_BACKUP_DIR SOULSTACK_DBSTUDIO_KEY_FILE PGDATABASE PGUSER PGPASSWORD PGSERVICE PGOPTIONS
unset DESKTOP_TEST_COLD DESKTOP_TEST_REOPEN DESKTOP_TEST_PORT DESKTOP_TEST_HOME
cleanup() {
  local folder
  for folder in "$scratch/web-fixture" "$scratch/desktop-fixture"; do
    if [[ -f "$folder/pg/postmaster.pid" ]]; then
      SOUL_HOME="$folder" bash "$runtime/scripts/db.sh" stop || { echo "保留临时工作区 $scratch 以便停止数据库。" >&2; return 1; }
    fi
  done
  cd "$repo"
  rm -rf "$scratch"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP
mkdir -p "$scratch/desktop-fixture" "$scratch/audio"
cd "$runtime"
export SOUL_HOME="$scratch/web-fixture"
bash scripts/db.sh > "$scratch/db.log"
unset DESKTOP_TEST_AUDIO
if [[ "${SOULSTACK_DESKTOP_SPEECH:-0}" == 1 ]]; then
  export DESKTOP_TEST_AUDIO="$scratch/qa-meeting.wav"
  if [[ -n "${SOULSTACK_DESKTOP_FIXTURE_DIR:-}" ]]; then
    cp "$SOULSTACK_DESKTOP_FIXTURE_DIR/story.wav" "$DESKTOP_TEST_AUDIO"
    cp "$SOULSTACK_DESKTOP_FIXTURE_DIR/pause.wav" "$scratch/qa-interrupt.wav"
  else
    /usr/bin/say -v Tingting -o "$scratch/qa-meeting.aiff" '明天下午三点，提醒我参加项目会议。'
    /usr/bin/afconvert -f WAVE -d LEI16@16000 "$scratch/qa-meeting.aiff" "$DESKTOP_TEST_AUDIO"
    /usr/bin/say -v Tingting -o "$scratch/qa-interrupt.aiff" '等一下。'
    /usr/bin/afconvert -f WAVE -d LEI16@16000 "$scratch/qa-interrupt.aiff" "$scratch/qa-interrupt.wav"
  fi
fi
"$runtime/bin/node" scripts/check-desktop.mjs "$app/Contents/MacOS/SoulStack" "$scratch"
unset DESKTOP_TEST_AUDIO
bash scripts/db.sh stop
export DESKTOP_TEST_PORT="$("$runtime/bin/node" -e 'const s=require("node:net").createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')"
[[ "$DESKTOP_TEST_PORT" -ge 1024 && "$DESKTOP_TEST_PORT" -ne 4761 ]]
export SOUL_HOME="$scratch/desktop-fixture" DESKTOP_TEST_HOME="$scratch/desktop-fixture" DESKTOP_TEST_COLD=1
cd "$scratch"
"$app/Contents/MacOS/SoulStack"
pg="$runtime/pg/bin"
export PGHOST="$SOUL_HOME" PGPORT=54836 PGUSER=soulstack
"$pg/psql" -XAt -d soul_stack -c 'SELECT count(*) FROM note_pages' |grep -qx 1
"$pg/psql" -XAt -d soul_stack -c "SELECT setting FROM pg_config WHERE name='BINDIR'" |grep -Fqx "$pg"
"$pg/pg_dump" -Fc -d soul_stack -f "$scratch/backup.dump"
"$pg/pg_restore" --list "$scratch/backup.dump" >"$scratch/tables.txt"
grep -q 'TABLE DATA public navigation_settings' "$scratch/tables.txt"
bash "$runtime/scripts/db.sh" stop
DESKTOP_TEST_REOPEN=1 "$app/Contents/MacOS/SoulStack"
echo 'Mac 版共用服务、独立冷启动、数据库备份和重启后保留数据均通过。'
