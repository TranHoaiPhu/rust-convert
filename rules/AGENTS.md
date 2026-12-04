# Rust Convert Engineering Rules

Standing rules when assessing, planning, porting, or verifying any codebase migration to Rust:

- **Load the matching skill first.** Use `rust-convert-assess`, `rust-convert-plan`, `rust-convert-port`, `rust-convert-oracle`, `rust-convert-guard`, or `rust-convert-cutover` to match the active stage instead of improvising ad-hoc rewrites.
- **Honest triage first.** Run `npx rust-convert assess .` before proposing a rewrite. Clearly report `keep-in-host` and `blocked` modules with technical reasons instead of converting everything blindly.
- **No fine-grained FFI thrashing.** Do not bridge inner-loop/per-token functions across FFI. Either port the entire hot path or batch inputs coarsely, and verify net speedup including FFI marshalling cost.
- **Immutable oracle & strict assertions.** Run `npx rust-convert guard lock .` before editing. Weakening an assertion (such as replacing exact byte equality with `.is_ok()`), skipping a test, or altering golden cases to turn CI green is a hard failure.
- **Faithful port before refactoring.** Preserve existing behavior (including known quirks) until differential parity reaches 100%, then fix bugs or reshape idioms in separate reviewed changes.
- **Loop-3 memory persistence.** Turn every human review finding and production/shadow diff into a permanent rule via `npx rust-convert memory add` plus a regression fixture.
