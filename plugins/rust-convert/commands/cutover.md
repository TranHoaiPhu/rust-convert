---
description: Verify differential parity, test integrity, kill-switch rollback, and benchmark proofs before enabling a Rust path.
---

Load the `rust-convert-cutover` skill and verify every cutover gate for `$ARGUMENTS`:
1. `git diff <base-ref>` test and fixture integrity review passes with 0 violations.
2. Differential verification shows verified parity across the deterministic golden and integration corpus.
3. Benchmarks include full FFI/IPC overhead and confirm net improvement (or explicitly document why not).
4. Runtime kill switch and rollback path are tested and documented.
5. Confirmed parity invariants have permanent regression tests and updated in-repo migration notes.
