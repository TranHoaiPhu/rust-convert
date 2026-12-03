# Changelog

All notable changes to `rust-convert` are documented in this file.

## [1.0.0] - 2026-12-03

### Added
- Zero-dependency polyglot repository assessment engine (`rust-convert assess`) supporting 11 source ecosystems with honest `port-hot-path`, `port-batch-ffi`, `keep-in-host`, and `blocked` verdicts.
- FFI-boundary economics detection (`FFI-CHATTER-STREAM`) and 16-rule semantic parity trap scanner (including Python `json.dumps` ASCII escaping, floor division/modulo, banker's rounding, JS UTF-16 indexing, already-compiled Numba/PyTorch/NumPy kernels, ORM glue, and dynamic `eval`/`exec`).
- Wave-ordered migration planner (`rust-convert plan`) with topological dependency waves, cycle clustering, dependency-to-crate substitution matrix, Keep-in-Host ledger, and 3-loop verification blueprint.
- Anti-test-weakening integrity gate (`rust-convert guard lock` / `verify`) detecting dropped tests, strict-to-weak assertion downgrades, newly skipped tests, golden fixture tampering, `unimplemented!`/`todo!` stubs, and unannotated `unsafe` blocks.
- CLI and HTTP differential oracle (`rust-convert oracle`) with byte-offset fingerprinting, automatic semantic trap classification (`JSON_ASCII_ESCAPE_MISMATCH`, `JSON_KEY_ORDER_MISMATCH`, `LINE_ENDING_MISMATCH`, float tolerance), cluster ranking, and `--redact` zero-payload-read mode.
- Loop-3 memory rule ledger (`rust-convert memory`) synced to `.rust-convert/memory.json` and `.rust-convert/RULES.md`, automatically injected via `hooks/session-context.js`.
- Six engineering skills (`rust-convert-assess`, `rust-convert-plan`, `rust-convert-port`, `rust-convert-oracle`, `rust-convert-guard`, `rust-convert-cutover`), four read-only reviewer agents, five slash commands, and native packaging for Claude Code, Pi Coding Agent (`pi.dev`), Antigravity, Codex CLI, Cursor, Gemini CLI, OpenCode, GitHub Copilot, and `skills.sh`.
