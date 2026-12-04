#!/usr/bin/env node
import fs from "node:fs";
import process from "node:process";
import { getGuardLockPath } from "../src/guard/integrity-guard.js";
import { formatMemoryForHook } from "../src/memory/ledger.js";

function buildContext(cwd) {
  const parts = [
    "rust-convert is active. Before porting any codebase to Rust, run `npx rust-convert assess .` and load the matching skill (rust-convert-assess, rust-convert-plan, rust-convert-port, rust-convert-oracle, rust-convert-guard, or rust-convert-cutover).",
    "Never convert UI, ORM glue, or already-compiled native kernels blindly, never bridge hot per-token loops across FFI, and lock test assertions (`npx rust-convert guard lock .`) before editing.",
  ];

  try {
    if (fs.existsSync(getGuardLockPath(cwd))) {
      parts.push(
        "A guard lockfile (.rust-convert/guard-lock.json) is active: run `npx rust-convert guard verify .` before claiming any port complete."
      );
    }
  } catch {
    // Non-fatal: do not block session startup on filesystem errors.
  }

  const memoryNote = formatMemoryForHook(cwd);
  if (memoryNote) {
    parts.push(memoryNote);
  }

  return parts.join(" ");
}

const contextText = buildContext(process.cwd());
const isCursorOnly = Boolean(process.env.CURSOR_PLUGIN_ROOT) && !process.env.CLAUDE_PLUGIN_ROOT;

if (isCursorOnly) {
  process.stdout.write(`${JSON.stringify({ additional_context: contextText })}\n`);
} else {
  // Claude Code SessionStart hook JSON schema
  process.stdout.write(
    `${JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "SessionStart",
        additionalContext: contextText,
      },
    })}\n`
  );
}
