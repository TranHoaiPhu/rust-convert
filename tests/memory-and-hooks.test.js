import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { lockGuard } from "../src/guard/integrity-guard.js";
import { addMemoryRule, listMemoryRules, removeMemoryRule } from "../src/memory/ledger.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HOOK_SCRIPT = path.join(REPO_ROOT, "hooks", "session-context.js");

test("Loop-3 memory ledger persists monotonically, rejects non-strings, and SessionStart hook emits Claude & Cursor schemas safely", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rc-mem-"));
  try {
    assert.throws(() => addMemoryRule(dir, { rule: 12345 }), /non-empty string/);

    const first = addMemoryRule(dir, {
      rule: "Preserve Python ensure_ascii=True escaping on prompt payloads",
      category: "byte-parity",
      trap: "PY-JSON-ASCII",
      evidence: "oracle cluster #1",
    });
    assert.equal(first.added, true);
    assert.equal(first.entry.id, "MEM-001");

    const dup = addMemoryRule(dir, {
      rule: "preserve   python ensure_ascii=true escaping on prompt payloads",
      category: "byte-parity",
    });
    assert.equal(dup.added, false);
    assert.equal(dup.total, 1);

    const second = addMemoryRule(dir, {
      rule: "Use f64::round_ties_even() to match Python round()",
      category: "numeric-parity",
      trap: "PY-BANKER-ROUND",
    });
    assert.equal(second.entry.id, "MEM-002");

    // Removing highest ID must NOT recycle MEM-002 on next insert
    assert.equal(removeMemoryRule(dir, "MEM-002").removed, true);
    const third = addMemoryRule(dir, { rule: "Use IndexMap when key order reaches wire output" });
    assert.equal(third.entry.id, "MEM-003");
    assert.equal(listMemoryRules(dir).length, 2);

    const rulesMd = fs.readFileSync(path.join(dir, ".rust-convert", "RULES.md"), "utf8");
    assert.match(rulesMd, /MEM-001/);
    assert.match(rulesMd, /MEM-003/);

    lockGuard(dir);

    // 1. Claude Code schema (default / CLAUDE_PLUGIN_ROOT)
    const claudeEnv = { ...process.env, CLAUDE_PLUGIN_ROOT: REPO_ROOT };
    delete claudeEnv.CURSOR_PLUGIN_ROOT;
    const claudeProc = spawnSync(process.execPath, [HOOK_SCRIPT], {
      cwd: dir,
      env: claudeEnv,
      encoding: "utf8",
      windowsHide: true,
    });
    assert.equal(claudeProc.status, 0);
    const claudePayload = JSON.parse(claudeProc.stdout);
    assert.equal(claudePayload.hookSpecificOutput?.hookEventName, "SessionStart");
    assert.match(claudePayload.hookSpecificOutput.additionalContext, /rust-convert is active/);
    assert.match(claudePayload.hookSpecificOutput.additionalContext, /guard-lock\.json/);
    assert.match(claudePayload.hookSpecificOutput.additionalContext, /MEM-001/);
    assert.match(claudePayload.hookSpecificOutput.additionalContext, /MEM-003/);

    // 2. Cursor schema (CURSOR_PLUGIN_ROOT set without CLAUDE_PLUGIN_ROOT)
    const cursorEnv = { ...process.env, CURSOR_PLUGIN_ROOT: REPO_ROOT };
    delete cursorEnv.CLAUDE_PLUGIN_ROOT;
    delete cursorEnv.PLUGIN_ROOT;
    const cursorProc = spawnSync(process.execPath, [HOOK_SCRIPT], {
      cwd: dir,
      env: cursorEnv,
      encoding: "utf8",
      windowsHide: true,
    });
    assert.equal(cursorProc.status, 0);
    const cursorPayload = JSON.parse(cursorProc.stdout);
    assert.match(cursorPayload.additional_context, /MEM-001/);

    // 2b. Antigravity schema (PLUGIN_ROOT set + workspace cwd passed on stdin)
    const agyEnv = { ...process.env, PLUGIN_ROOT: REPO_ROOT };
    delete agyEnv.CLAUDE_PLUGIN_ROOT;
    delete agyEnv.CURSOR_PLUGIN_ROOT;
    const agyProc = spawnSync(process.execPath, [HOOK_SCRIPT], {
      cwd: REPO_ROOT,
      input: JSON.stringify({ cwd: dir, hookEventName: "SessionStart" }),
      env: agyEnv,
      encoding: "utf8",
      windowsHide: true,
    });
    assert.equal(agyProc.status, 0);
    const agyPayload = JSON.parse(agyProc.stdout);
    assert.match(agyPayload.injectSteps?.[0]?.systemMessage?.systemMessage || "", /MEM-001/);

    // Antigravity returns silent {} on unrelated workspaces with no .rust-convert state
    const cleanDir = fs.mkdtempSync(path.join(os.tmpdir(), "rc-clean-ws-"));
    try {
      const agyQuiet = spawnSync(process.execPath, [HOOK_SCRIPT], {
        cwd: REPO_ROOT,
        input: JSON.stringify({ cwd: cleanDir, hookEventName: "SessionStart" }),
        env: agyEnv,
        encoding: "utf8",
        windowsHide: true,
      });
      assert.equal(agyQuiet.status, 0);
      assert.deepEqual(JSON.parse(agyQuiet.stdout), {});
    } finally {
      fs.rmSync(cleanDir, { recursive: true, force: true });
    }

    // 3. Corrupted memory.json must NEVER crash the hook
    fs.writeFileSync(path.join(dir, ".rust-convert", "memory.json"), "{corrupt json", "utf8");
    const corruptProc = spawnSync(process.execPath, [HOOK_SCRIPT], {
      cwd: dir,
      env: claudeEnv,
      encoding: "utf8",
      windowsHide: true,
    });
    assert.equal(corruptProc.status, 0);
    const corruptPayload = JSON.parse(corruptProc.stdout);
    assert.match(corruptPayload.hookSpecificOutput.additionalContext, /could not be parsed/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("SessionStart hook does not hang when stdin pipe stays open without EOF", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rc-stdin-open-"));
  try {
    const claudeEnv = { ...process.env, CLAUDE_PLUGIN_ROOT: REPO_ROOT };
    delete claudeEnv.CURSOR_PLUGIN_ROOT;
    delete claudeEnv.PLUGIN_ROOT;

    const result = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [HOOK_SCRIPT], {
        cwd: dir,
        env: claudeEnv,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
      let stdout = "";
      let stderr = "";
      const guardTimer = setTimeout(() => {
        child.kill();
        reject(new Error("Hook hung when stdin remained open"));
      }, 3000);
      child.stdout.on("data", (chunk) => {
        stdout += chunk.toString("utf8");
      });
      child.stderr.on("data", (chunk) => {
        stderr += chunk.toString("utf8");
      });
      child.on("close", (code) => {
        clearTimeout(guardTimer);
        resolve({ code, stdout, stderr });
      });
      // Intentionally do NOT call child.stdin.end() to simulate hosts with an open pipe.
    });

    assert.equal(result.code, 0, result.stderr);
    const payload = JSON.parse(result.stdout);
    assert.equal(payload.hookSpecificOutput?.hookEventName, "SessionStart");
    assert.match(payload.hookSpecificOutput.additionalContext, /rust-convert is active/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
