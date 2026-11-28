#!/bin/sh
# Claude Code hook (SessionStart, UserPromptSubmit, Stop) for the reopen-tab mod: records which
# Claude session this Herdr terminal runs, so a reopen resumes that session and not the folder's
# newest. Writes data/<this mod>/sessions/<HC_TERMINAL_ID>.json: {session_id, cwd, busy, ts, transcript}.
# Silent and always exits 0: a hook's stdout reaches Claude's context.
exec >/dev/null 2>&1
# Interactive Claude only. `claude -p`, the SDK and editors report another entrypoint, and they
# inherit the pane's HC_TERMINAL_ID when run inside it.
[ "${CLAUDE_CODE_ENTRYPOINT:-}" = cli ] || exit 0
case ${HC_TERMINAL_ID:-} in '' | *[!A-Za-z0-9_-]*) exit 0 ;; esac
command -v jq || exit 0
here=${0%/*}
dir=${HERDR_APP_HOME:-${XDG_CONFIG_HOME:-$HOME/.config}/herdr-app}/data/${here##*/}/sessions
file=$dir/$HC_TERMINAL_ID.json
[ -d "$dir" ] || mkdir -p "$dir" || exit 0
prev=
[ -f "$file" ] && { read -r prev <"$file" || :; }
# cwd is where Claude started: the hook's cwd follows Bash `cd`, so only a fresh start takes it.
# Busy: a prompt sets it, Stop clears it, and so does a new session, except after a compaction,
# which can happen mid-turn. Subagent events (agent_id) are ignored.
jq -c --arg prev "$prev" '
  ($prev | try fromjson catch null) as $p
  | select((.agent_id // "") == "" and (.session_id // "") != "")
  | (now * 1000 | floor) as $ts
  | ($p != null and $p.session_id == .session_id) as $same
  | if .hook_event_name == "SessionStart" then
      { session_id,
        cwd: (if .source == "startup" or $p == null then .cwd else ($p.cwd // .cwd) end),
        busy: (if .source == "compact" and $same then ($p.busy // false) else false end),
        ts: $ts, transcript: .transcript_path }
    elif .hook_event_name == "UserPromptSubmit" or .hook_event_name == "Stop" then
      (if $same then $p else { session_id, cwd, transcript: .transcript_path } end)
      + { busy: (.hook_event_name == "UserPromptSubmit"), ts: $ts }
    else empty end' >"$file.$$" && [ -s "$file.$$" ] && mv -f "$file.$$" "$file"
rm -f "$file.$$"
exit 0
