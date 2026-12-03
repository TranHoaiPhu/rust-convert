# Rust Convert — Standing Engineering Instructions

Load the matching bundled skill before analyzing, planning, porting, verifying, or cutting over any codebase to Rust:

- `rust-convert-assess` — honest Keep-vs-Port triage and FFI boundary economics
- `rust-convert-plan` — wave-ordered migration plan, crate matrix, and approval gate
- `rust-convert-port` — faithful-first Rust translation and language semantic traps
- `rust-convert-oracle` — 3-loop differential verification and redacted byte-fingerprint diffs
- `rust-convert-guard` — anti-test-weakening lock and oracle fixture integrity
- `rust-convert-cutover` — shadow parity, kill-switch validation, and zero-downtime switchover

Ground every architectural recommendation in measured tool output (`npx rust-convert assess`, `plan`, `guard`, `oracle`, `memory`). Never convert UI, ORM glue, or already-compiled native kernels without profiled proof, and never weaken test assertions to make a port pass.
