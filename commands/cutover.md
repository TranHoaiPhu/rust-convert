---
description: Verify shadow parity, guard integrity, kill-switch rollback, and benchmark proofs before production cutover to Rust.
---

Load the `rust-convert-cutover` skill and verify every cutover gate:
1. `npx rust-convert guard verify .` passes with 0 violations.
2. Differential oracle (`npx rust-convert oracle`) shows verified parity on the golden and shadow corpus.
3. Benchmarks include full FFI/proxy overhead and confirm net improvement (or explicitly document why not).
4. Runtime kill switch and rollback path are tested and documented.
5. Loop-3 rules from PR reviews and shadow diffs are recorded in `.rust-convert/memory.json`.
