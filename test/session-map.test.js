import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";

const hook = fileURLToPath(new URL("../mods/reopen-tab/session-map.sh", import.meta.url));
const mod = basename(dirname(hook));
const home = mkdtempSync(join(tmpdir(), "session-map-"));
const dir = join(home, "data", mod, "sessions");
const file = (t = "t9") => join(dir, `${t}.json`);
const read = (t) => JSON.parse(readFileSync(file(t), "utf8"));
const ID = "11111111-aaaa-4bbb-8ccc-000000000001";
const ID2 = "22222222-aaaa-4bbb-8ccc-000000000002";

// Runs the hook as Claude would, with a hook input on stdin.
function run(input, env = {}) {
  const r = spawnSync("sh", [hook], {
    input: typeof input === "string" ? input : JSON.stringify(input),
    env: { PATH: process.env.PATH, HOME: home, HERDR_APP_HOME: home, HC_TERMINAL_ID: "t9", CLAUDE_CODE_ENTRYPOINT: "cli", ...env },
    encoding: "utf8",
  });
  assert.equal(r.status, 0, "always exits 0");
  assert.equal(r.stdout, "", "prints nothing: stdout would reach Claude");
  return r;
}
const event = (hook_event_name, extra = {}) => ({ hook_event_name, session_id: ID, cwd: "/src/app", transcript_path: `/t/${ID}.jsonl`, ...extra });
const fresh = () => rmSync(dir, { recursive: true, force: true });

test("SessionStart, UserPromptSubmit and Stop keep the terminal's session and whether Claude is mid-turn", () => {
  fresh();
  run(event("SessionStart", { source: "startup" }));
  const start = read();
  assert.deepEqual({ ...start, ts: 0 }, { session_id: ID, cwd: "/src/app", busy: false, ts: 0, transcript: `/t/${ID}.jsonl` });
  assert.ok(Math.abs(start.ts - Date.now()) < 5000);
  run(event("UserPromptSubmit", { prompt: "fix it", cwd: "/src/app/web" }));
  assert.equal(read().busy, true);
  assert.equal(read().cwd, "/src/app", "a Bash cd does not move where Claude started");
  run(event("Stop", { cwd: "/src/app/web" }));
  assert.equal(read().busy, false);
  assert.deepEqual(readdirSync(dir), ["t9.json"], "no temp files left");
});

test("/clear picks up the new session, a compaction mid-turn stays busy", () => {
  fresh();
  run(event("SessionStart", { source: "startup" }));
  run(event("UserPromptSubmit"));
  run(event("SessionStart", { source: "compact", cwd: "/elsewhere" }));
  assert.equal(read().busy, true);
  assert.equal(read().cwd, "/src/app");
  run(event("SessionStart", { source: "clear", session_id: ID2, transcript_path: `/t/${ID2}.jsonl`, cwd: "/src/app/web" }));
  assert.deepEqual({ ...read(), ts: 0 }, { session_id: ID2, cwd: "/src/app", busy: false, ts: 0, transcript: `/t/${ID2}.jsonl` });
});

test("a session that began before the hook existed is picked up by its next prompt", () => {
  fresh();
  run(event("SessionStart", { source: "startup" }));
  run(event("UserPromptSubmit", { session_id: ID2, transcript_path: `/t/${ID2}.jsonl` }));
  assert.equal(read().session_id, ID2);
  assert.equal(read().busy, true);
});

test("claude -p, SDK runs, subagents and terminals outside Herdr leave the mapping alone", () => {
  fresh();
  run(event("SessionStart", { source: "startup" }));
  const before = readFileSync(file(), "utf8");
  run(event("SessionStart", { source: "startup", session_id: ID2 }), { CLAUDE_CODE_ENTRYPOINT: "sdk-cli" });
  run(event("UserPromptSubmit", { session_id: ID2 }), { CLAUDE_CODE_ENTRYPOINT: "sdk-ts" });
  run(event("Stop", { session_id: ID2 }), { CLAUDE_CODE_ENTRYPOINT: "" });
  run(event("UserPromptSubmit", { agent_id: "a1" }));
  run(event("SessionEnd"));
  run("not json");
  assert.equal(readFileSync(file(), "utf8"), before);
  for (const t of ["", "../x", "a/b", "t 1"]) run(event("SessionStart", { source: "startup" }), { HC_TERMINAL_ID: t });
  assert.deepEqual(readdirSync(dir), ["t9.json"]);
  run(event("SessionStart", { source: "startup" }), { HC_TERMINAL_ID: undefined });
  assert.deepEqual(readdirSync(dir), ["t9.json"]);
});

test("a damaged file is replaced on the next event", () => {
  fresh();
  run(event("SessionStart", { source: "startup" }));
  writeFileSync(file(), "{oops");
  run(event("UserPromptSubmit"));
  assert.equal(read().session_id, ID);
  assert.equal(read().busy, true);
});

test("the data folder is named after the mod folder", () => {
  fresh();
  run(event("SessionStart", { source: "startup" }));
  assert.ok(existsSync(join(home, "data", mod, "sessions", "t9.json")));
});

// Shared CI machines are too noisy for a timing bound; run it locally.
test("it runs in well under 50 ms", { skip: process.env.CI ? "timing is checked locally" : false }, () => {
  fresh();
  const times = [];
  for (let i = 0; i < 21; i++) {
    const t = performance.now();
    run(event(i % 2 ? "Stop" : "UserPromptSubmit"));
    times.push(performance.now() - t);
  }
  const median = times.sort((a, b) => a - b)[10];
  assert.ok(median < 50, `median ${median.toFixed(1)} ms`);
});
