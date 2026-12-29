# rust-convert (Claude Directory Plugin)

Honest polyglot Rust migration triage, FFI-boundary architecture planning, anti-test-weakening guard discipline, and 3-loop differential verification workflows for Claude Code and Claude.

## What It Does

Porting Python, TypeScript/JavaScript, Go, Java, Kotlin, C/C++, C#, Ruby, PHP, Swift, or PowerShell code to Rust usually fails for three engineering reasons rather than Rust syntax:

1. **Porting the wrong layers** (UI, I/O-bound ORM/CRUD controllers, framework glue, or already-compiled native kernels).
2. **Chatty per-item FFI boundaries** (calling across PyO3, napi-rs, cgo, or JNI inside a streaming or inner loop).
3. **Weakened tests and silent wire drift** (downgrading strict equality assertions, skipping failing cases, or overlooking escaping, rounding, division, UTF-16, or map-ordering mismatches).

This plugin is 100% self-contained: pure Markdown workflows, slash commands, and read-only reviewer agents using Claude's built-in file reading and search tools, Git diff checks, and standard project build/test tools (`cargo` and the repository's existing test runners).

## Included Components

### Skills (6)
- `rust-convert-assess` — Keep-vs-Port triage across 11 languages and streaming vs. batch FFI evaluation.
- `rust-convert-plan` — Wave-ordered migration roadmap, Keep-in-Host ledger, crate substitutions, equivalence contract, and rollback switch.
- `rust-convert-guard` — Anti-test-weakening discipline and golden fixture integrity checks using Git diffs and SHA-256 checksums.
- `rust-convert-port` — Faithful-first Rust translation rules plus polyglot semantic trap reference.
- `rust-convert-oracle` — 3-loop differential verification protocol with byte-level clustering, redacted diff reporting, and project invariant notes.
- `rust-convert-cutover` — Pre-cutover verification gates, end-to-end benchmarking, and rollback checklist.

### Slash Commands (5)
- `/assess` — Run a Rust portability triage on the target directory.
- `/plan` — Generate a phased migration plan and Keep-in-Host ledger.
- `/guard` — Record a pre-port test baseline or verify zero assertion weakening and fixture tampering.
- `/oracle` — Run differential parity verification and rank mismatch clusters.
- `/cutover` — Check every gate before enabling a Rust path in production.

### Read-Only Reviewer Agents (4)
- `portability-skeptic` — Challenges proposed Rust ports to eliminate low-ROI rewrites and chatty FFI boundaries.
- `ffi-boundary-architect` — Reviews crossing frequency, runtime contention, copy overhead, and rollback safety.
- `semantic-parity-auditor` — Hunts silent byte-level, numeric, Unicode, ordering, regex, and error-path mismatches.
- `test-integrity-reviewer` — Audits diffs for weakened assertions, deleted or skipped tests, and tampered fixtures.

## Privacy & Scope

- Runs entirely within the user's project workspace.
- Zero external packages, zero network requests, zero telemetry, zero credentials, and zero machine-wide modifications.
- No hooks, no bundled executables, and no MCP server process are included.

## License

MIT — see [LICENSE](LICENSE).
