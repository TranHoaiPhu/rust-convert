# Rust Convert — Standing Engineering Instructions

1. **Assess honestly before proposing Rust.** Run `npx rust-convert assess .` first. Explicitly state which units belong in Rust (`port-hot-path`, `port-batch-ffi`) and which must stay in the host language (`keep-in-host`: UI, ORM/CRUD glue, already-compiled NumPy/Numba/PyTorch kernels, tiny low-compute helpers) or are `blocked` by dynamic code.
2. **Avoid chatty FFI boundaries.** Never bridge a per-token, per-row, or streaming inner parser across FFI. Migrate the full cohesive hot path or batch items coarsely, and benchmark end-to-end with bridge overhead included.
3. **Lock tests before writing Rust.** Run `npx rust-convert guard lock .` before touching code or tests. Never weaken assertions (`assert_eq!` -> `assert!(is_ok())`), skip tests, delete tests, or modify golden fixtures to get a green build.
4. **Verify behavior via 3-Loop Differential Oracle.** Green unit tests are necessary but not sufficient. Compare legacy baseline vs Rust candidate at byte level with `npx rust-convert oracle` (`--redact` for sensitive payloads), fix the largest mismatch cluster first, and persist every discovered invariant via `npx rust-convert memory add`.
5. **Ship behind a kill switch.** Keep the original implementation intact beside the Rust path until shadow parity, `guard verify`, and end-to-end benchmarks pass.
