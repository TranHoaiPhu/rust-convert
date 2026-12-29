---
name: rust-convert-guard
description: Use when locking tests before a Rust migration, when tests fail against a Rust port, or before claiming a Rust conversion passes CI.
---

# Anti-Test-Weakening & Oracle Integrity Guard

## Core Integrity Rule

Never weaken an assertion, comment out or skip a test, or edit a golden fixture to make a port pass.

When both ported code and tests are edited under pressure, subtle assertion downgrades (`assert_eq!(rust_bytes, python_bytes)` -> `assert!(res.is_ok())`) produce a green CI pipeline that catastrophically diverges on real traffic.

## Verification Workflow

1. **Pre-Port Baseline (before writing any Rust code):**
   Record the base commit (`git rev-parse HEAD`), test file inventory, strict equality assertion counts, and SHA-256 checksums of golden fixtures (`.jsonl`, `.golden`, `.snap`) in the migration plan or a user-approved in-repo checklist.

2. **Verification Before Any Milestone (anchored against the base branch):**
   Run:
   ```bash
   git diff <base-ref> -- <test-and-fixture-paths>
   ```
   Audit every modified, deleted, or newly skipped test and golden fixture file. Fail the review immediately if any of the following appear:
   - Weakened or laundered assertions (`assert_eq!` -> `assert!(x.is_ok())`, `assert_eq!(x.is_ok(), true)`, `toBeTruthy()`, tautologies like `assert_eq!(2, 2)`)
   - Commented-out assertions or removed test cases
   - Skipped or focused markers (`#[ignore]`, `#[cfg(any())]`, `@pytest.mark.skip`, `@pytest.mark.skipif`, `@pytest.mark.xfail`, `xit`, `.only`)
   - Altered or deleted golden fixtures without explicit user sign-off
   - Leftover stubs (`todo!()`, `unimplemented!()`) or `unsafe` blocks lacking a `// SAFETY:` explanation

## Handling Genuine Contract Changes vs. Deadlines

- **If a test fails because the Rust port differs** (e.g., `serde_json` raw UTF-8 vs. Python `\ud83d\udd25`, or `f64::round` vs. `f64::round_ties_even`): **fix the Rust port**, never the test.
- **If a deadline expires before the Rust fix is verified:** Do **NOT** weaken or `#[ignore]` the failing tests to fake a green build. Keep the Rust port behind its runtime kill switch so the project stays on the verified host baseline until parity is 100%.
- **If the user explicitly decides to change legacy behavior** (e.g., adopting raw UTF-8 JSON intentionally):
  1. Wait for the user's explicit written confirmation (never infer permission from "make CI green").
  2. Document the contract change in a user-approved in-repo migration note.
  3. Update the test/fixture in its own dedicated commit and record the new baseline checksum.

## Rationalizations to Reject

| Excuse | Reality |
| --- | --- |
| "We have 15 minutes before the demo; just make CI green" | Shipping a broken port behind a fake green build causes regressions. Use the kill switch and run the verified host baseline instead. |
| "The JSON parses identically, so checking `.is_ok()` or parsed equality is enough" | Byte-level differences (ASCII escapes, key order, float format) break caches, signatures, and downstream parsers. Fix the serializer or obtain an explicit ADR. |
| "I'll just `#[ignore]` these 2 rounding edge cases with a TODO" | Skipped tests silently rot and ship wrong numbers (`round(2.5)` -> `3` vs. `2`). Fix with `f64::round_ties_even()`. |
| "Almost all tests already pass; these remaining ones are tiny edge cases" | Passing most existing integration tests still hides major divergence on boundary inputs and serialization edge cases. |
| "I didn't delete the test, I just relaxed or wrapped the assertion" | Replacing `assert_eq!` with `assert!(x.is_ok())`, `assert_eq!(x.is_ok(), true)`, or a tautology destroys the oracle. |
| "I'll just update the baseline checksums to match my edited tests" | Resetting baselines after editing tests defeats integrity verification. Always anchor diffs against the base Git ref. |

## Red Flags — STOP and Revert Test Edits Immediately

- Editing or commenting out assertions in a baseline test file while fixing a Rust failure
- Replacing `assert_eq!` / `deepStrictEqual` with `.is_ok()`, `assert_eq!(x.is_ok(), true)`, tautologies (`assert_eq!(2, 2)`), or `toBeTruthy()`
- Adding `#[ignore]`, `#[cfg(any())]`, `@pytest.mark.xfail`, `@pytest.mark.skipif`, `xit`, or `.only`
- Updating baseline checksums after modifying tests without explicit user approval
- Modifying `.jsonl` / `.golden` / `.snap` files without an explicit user ADR

Before final cutover, dispatch the read-only `test-integrity-reviewer` agent on `git diff`.
