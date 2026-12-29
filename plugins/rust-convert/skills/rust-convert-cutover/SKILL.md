---
name: rust-convert-cutover
description: Use when a Rust port appears complete and before enabling the Rust path, removing legacy fallbacks, publishing performance claims, or declaring a migration done.
---

# Safe Cutover & Verification Before Completion

Never declare a Rust migration complete or enable the Rust path based on unit tests alone. Every claim of parity, speedup, and rollback safety requires fresh command output from the current commit.

## Mandatory Cutover Gates (All Must Pass)

1. **Test & Fixture Integrity Gate:**
   Audit `git diff <base-ref> -- <test-and-fixture-paths>` and confirm zero weakened assertions, zero dropped/skipped tests, zero fixture tampering, zero stubs (`todo!()`/`unimplemented!()`), and zero undocumented `unsafe`.

2. **Rust Compiler & Lint Gate:**
   Run and read fresh output of:
   - `cargo fmt --check`
   - `cargo clippy --all-targets -- -D warnings`
   - `cargo test`

3. **Differential Parity Proof:**
   - Confirm `100%` pass across the deterministic golden and integration corpus (or quote every explicitly approved exception/tolerance verbatim on the first line of your report).

4. **End-to-End Performance Proof (Bridge Overhead Included):**
   - Measure baseline vs. Rust **through the actual caller boundary** (including PyO3/napi-rs/cgo/IPC marshalling).
   - If the Rust port is **slower** than the host after bridge overhead, **do NOT ship it silently**—report the measured regression and either keep the unit in host or expand the Rust boundary to eliminate FFI crossings.

5. **Tested Runtime Kill Switch & Rollback:**
   - Verify a project feature flag or routing toggle immediately restores the legacy implementation without rebuilding.
   - Keep the legacy code intact beside the Rust path during initial rollout until metrics stabilize.

6. **Regression & Invariant Capture:**
   - Confirm every parity trap and review lesson from the migration has a permanent regression test and updated in-repo migration note.

## Final Report Contract

Report only verified evidence from this session:
- **Converted Units** (files, boundary mechanism, end state)
- **Kept in Host / Blocked Units** (confirmed untouched)
- **Gate Results** (exact diff integrity, `cargo`, and differential test counts—mark anything unexecuted `NOT VERIFIED`)
- **Measured Performance** (baseline vs. Rust end-to-end latency/CPU/RAM with bridge overhead)
- **Rollback Procedure** (exact project flag or toggle)
- **Recorded Invariants** (regression tests and migration notes added)
