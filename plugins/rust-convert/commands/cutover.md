---
description: Verify shadow parity, guard integrity, kill-switch rollback, and benchmark proofs before production cutover to Rust.
---

Load the `rust-convert-cutover` skill and verify every cutover gate for `$ARGUMENTS`:
1. `rust-convert guard verify .` (if installed) or manual diff review passes with 0 integrity violations.
2. Differential oracle (`rust-convert oracle` or equivalent byte-level check) shows verified parity on the golden and shadow corpus.
3. Benchmarks include full FFI/proxy overhead and confirm net improvement (or explicitly document why not).
4. Runtime kill switch and rollback path are tested and documented.
5. Loop-3 rules from PR reviews and shadow diffs are recorded in `.rust-convert/memory.json` and `.rust-convert/RULES.md`.
