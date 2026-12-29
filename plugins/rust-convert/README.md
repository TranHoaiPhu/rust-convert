# rust-convert (Claude Directory Plugin)

Honest polyglot Rust migration triage, FFI-boundary architecture planning, anti-test-weakening guard discipline, and 3-loop differential oracle workflows for Claude Code and Claude.

## What It Does

Porting Python, TypeScript/JavaScript, Go, Java, Kotlin, C/C++, C#, Ruby, PHP, Swift, or PowerShell code to Rust usually fails for three engineering reasons rather than Rust syntax:

1. **Porting the wrong layers** (UI, I/O-bound ORM/CRUD controllers, framework glue, or already-compiled native kernels).
2. **Chatty per-item FFI boundaries** (calling across PyO3, napi-rs, cgo, or JNI inside a streaming or inner loop).
3. **Weakened tests and silent wire drift** (downgrading strict equality assertions, skipping failing cases, or overlooking escaping, rounding, division, UTF-16, or map-ordering mismatches).

This community plugin bundles pure Markdown guidance, slash commands, and read-only reviewer agents so Claude follows an evidence-first migration workflow.

## Included Components

### Skills (6)
- `rust-convert-assess` — Keep-vs-Port triage across 11 languages and streaming vs. batch FFI evaluation.
- `rust-convert-plan` — Wave-ordered migration roadmap, Keep-in-Host ledger, crate substitutions, equivalence contract, and rollback switch.
- `rust-convert-guard` — Anti-test-weakening discipline and golden fixture integrity rules.
- `rust-convert-port` — Faithful-first Rust translation rules plus polyglot semantic trap reference.
- `rust-convert-oracle` — 3-loop differential verification protocol with privacy-preserving redaction and permanent memory ledger.
- `rust-convert-cutover` — Pre-cutover verification gates, end-to-end benchmarking, and rollback checklist.

### Slash Commands (5)
- `/assess` — Run a Rust portability triage on the target directory.
- `/plan` — Generate a phased migration plan and Keep-in-Host ledger.
- `/guard` — Lock pre-port tests or verify zero assertion weakening and fixture tampering.
- `/oracle` — Run differential parity verification and rank mismatch clusters.
- `/cutover` — Check every gate before enabling a Rust path in production.

### Read-Only Reviewer Agents (4)
- `portability-skeptic` — Challenges proposed Rust ports to eliminate low-ROI rewrites and chatty FFI boundaries.
- `ffi-boundary-architect` — Reviews crossing frequency, runtime contention, copy overhead, and rollback safety.
- `semantic-parity-auditor` — Hunts silent byte-level, numeric, Unicode, ordering, regex, and error-path mismatches.
- `test-integrity-reviewer` — Audits diffs for weakened assertions, deleted or skipped tests, and tampered fixtures.

## Install in Claude Code

```text
/plugin install rust-convert --marketplace TranHoaiPhu/rust-convert
```

## Standalone & Privacy

- Runs 100% locally with zero external API keys, credentials, or network hosts required.
- No hooks, no bundled executables, and no local MCP server process are included in this directory bundle.
- For optional automated static analysis, test-lock verification, and byte-level differential diffing via the companion `rust-convert` CLI, see the installation instructions at https://github.com/TranHoaiPhu/rust-convert#install. Every skill and command also works directly without the CLI installed.

## License

MIT — see [LICENSE](LICENSE).
