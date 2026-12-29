---
name: rust-convert-port
description: Use when translating source code from Python, TypeScript/JavaScript, Go, Java, Kotlin, C/C++, C#, Ruby, PHP, Swift, or PowerShell into Rust after a migration plan has been approved.
---

# Faithful-First Rust Porting

Translate existing behavior faithfully first, prove byte-level equivalence against differential tests, and only refactor for idioms or bug fixes in a separate reviewed change.

## Pre-Flight (Before Writing Rust)

1. **Confirm baseline test snapshot exists:** Ensure the base commit SHA, test inventory, and golden fixture checksums are recorded before editing.
2. **Read existing project migration notes:** Check any approved migration rules or parity notes already in the repository and uphold every recorded invariant.
3. **Read the language trap guide:** Open [references/semantic-traps.md](references/semantic-traps.md) for the unit's source language and inspect every `file:line` trap flagged during assessment.

## Core Porting Rules

1. **Port behavior as-is, bugs included:**
   - Do not "fix" a host bug while porting; mixed port+fix changes cannot be distinguished from regressions.
   - Once the faithful port passes differential verification and test-integrity audit at 100%, propose the bug fix as a separate commit with user approval.
2. **Preserve error contracts—never panic on host errors:**
   - Where the host raises/throws or returns an error, return `Result<T, E>` in Rust.
   - Never use `unwrap()`, `expect()`, or `panic!()` on reachable error paths. If an invariant is genuinely unreachable, mark it `// INFALLIBLE: <why>`.
3. **Zero unexplained `unsafe` and zero stubs:**
   - Prefer safe Rust ownership (`Vec`, `&[T]`, `IndexMap`, `Result`).
   - Isolate unavoidable FFI `unsafe` at the boundary shim with a `// SAFETY:` proof immediately above every block.
   - Never leave `unimplemented!()` or `todo!()` in gated code.
4. **Match subtle language semantics explicitly:**
   - **Python JSON:** `json.dumps` defaults to `ensure_ascii=True` (`\ud83d\udd25`) and `(", ", ": ")`; match via custom `serde_json::ser::Formatter` unless the approved plan explicitly specifies raw UTF-8.
   - **Python math:** Use `f64::round_ties_even()` (never hand-roll epsilon hacks that break on `-2.5` or large floats); implement explicit floor division/modulo for signed divisors.
   - **Ordered output:** Use `indexmap::IndexMap` or `BTreeMap` whenever map keys reach output; never `HashMap`.
   - **Regex:** Use `fancy-regex` when lookaround/backreferences exist; explicitly match ASCII vs. Unicode `\w`/`\d`/`\b`.
   - **PyO3 / napi-rs contention:** Release the Python GIL (`py.allow_threads`) on CPU-bound Rust work; keep host callbacks out of hot loops.
5. **Idiomatic pass comes AFTER parity:**
   - First pass: mirror control flow, edge cases, and error types until differential verification reaches 100%.
   - Second pass (optional): reshape internals cleanly while keeping 100% parity and zero test-integrity violations.

## Common Mistakes

- Fixing legacy quirks mid-port and breaking differential parity
- Using `HashMap` for JSON/structured output and causing flaky key-order diffs
- Hand-rolling float rounding with `f64::EPSILON` instead of `f64::round_ties_even()`
- Holding the Python GIL during CPU-bound Rust computation

Next recommended skill after compiling the port: `rust-convert-oracle`.
