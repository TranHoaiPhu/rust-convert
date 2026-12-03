import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { lockGuard } from "../src/guard/test-guard.js";
import { addMemoryRule, listMemoryRules, removeMemoryRule } from "../src/memory/ledger.js";

const HOOK_SCRIPT = path.resolve("hooks/session-context.js");

test("Loop-3 memory ledger persists, deduplicates, syncs RULES.md, and injects into SessionStart hook", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rc-mem-"));
  try {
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
    assert.equal(listMemoryRules(dir).length, 2);

    const rulesMd = fs.readFileSync(path.join(dir, ".rust-convert", "RULES.md"), "utf8");
    assert.match(rulesMd, /MEM-001/);
    assert.match(rulesMd, /MEM-002/);

    lockGuard(dir);

    const hookProc = spawnSync(process.execPath, [HOOK_SCRIPT], { cwd: dir, encoding: "utf8" });
    assert.equal(hookProc.status, 0);
    const payload = JSON.parse(hookProc.stdout);
    assert.match(payload.additional_context, /rust-convert is active/);
    assert.match(payload.additional_context, /guard-lock\.json/);
    assert.match(payload.additional_context, /MEM-001/);
    assert.match(payload.additional_context, /MEM-002/);

    const removed = removeMemoryRule(dir, "MEM-001");
    assert.equal(removed.removed, true);
    assert.equal(listMemoryRules(dir).length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
