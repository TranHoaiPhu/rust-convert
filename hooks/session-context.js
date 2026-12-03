#!/usr/bin/env node
import fs from "node:fs";
import process from "node:process";
import { getGuardLockPath } from "../src/guard/test-guard.js";
import { formatMemoryForHook } from "../src/memory/ledger.js";

const cwd = process.cwd();
const parts = [
  "rust-convert is active. Before porting any codebase to Rust, run `npx rust-convert assess .` and load the matching skill (rust-convert-assess, rust-convert-plan, rust-convert-port, rust-convert-oracle, rust-convert-guard, or rust-convert-cutover).",
  "Never convert UI/ORM/already-compiled native kernels blindly, never bridge hot per-token/per-item loops across FFI, and lock test assertions (`npx rust-convert guard lock .`) before editing.",
];

if (fs.existsSync(getGuardLockPath(cwd))) {
  parts.push("A guard lockfile (.rust-convert/guard-lock.json) is active: run `npx rust-convert guard verify .` before claiming any port complete.");
}

const memoryNote = formatMemoryForHook(cwd);
if (memoryNote) {
  parts.push(memoryNote);
}

process.stdout.write(`${JSON.stringify({ additional_context: parts.join(" ") })}\n`);
