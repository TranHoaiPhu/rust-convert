# Changelog

All notable changes to `rust-convert` are documented in this file.

## [1.0.0] - 2026-12-07

### Added
- Zero-dependency polyglot repository assessment engine (`rust-convert assess`) supporting 11 source ecosystems with `port-hot-path`, `port-batch-ffi`, `keep-in-host`, and `blocked` verdicts, Tarjan SCC cycle detection, O(N) stem-indexed dependency resolution, and contextual build-output exclusions.
- 17 comment- and literal-aware static detection rules covering FFI streaming boundaries, semantic parity traps (`PY-JSON-ASCII`, `PY-FLOOR-DIV`, `PY-BANKER-ROUND`, `JS-UTF16-INDEX`, `REGEX-BACKREF`), already-compiled native kernels, ORM glue, and dynamic evaluation blockers.
- Wave-ordered migration planner (`rust-convert plan`) with Keep-in-Host ledger, dependency-to-crate substitution matrix, and 3-loop verification blueprint.
- Comment-aware, balanced-parenthesis anti-test-weakening gate (`rust-convert guard lock` / `verify`) supporting `--against <git-ref>`, streaming raw/CRLF-normalized fixture hashing (unlimited size and binary-safe), and detection of commented-out assertions, `.is_ok(), true` laundering, tautologies, `#[cfg(any())]`, `xfail`/`skipif`/`.only`, stubs, and unannotated `unsafe`.
- CLI (sync + non-blocking async) and HTTP differential oracle (`rust-convert oracle`) with an exact RFC 8259 JSON tokenizer preserving int64 and `1.0` vs. `1` lexemes, manual HTTP redirects, header parity checks, `--stderr`, `--scrub`, `--repeat` median timing, per-case timeout/spawn resilience, and `--redact` privacy mode.
- Loop-3 memory rule ledger (`rust-convert memory`) synced to `.rust-convert/memory.json` and `.rust-convert/RULES.md`, injected via non-blocking `hooks/session-context.js` in Claude Code (`hookSpecificOutput`), Antigravity (`injectSteps` via `hooks.json`), and Cursor (`additional_context`) JSON schemas.
- Six engineering skills, four read-only reviewer personas, five slash commands, runnable `examples/polyglot-service` fixture, and multi-harness packaging for Claude Code, Pi Coding Agent (`pi.dev`), Antigravity, Codex CLI, Cursor, Gemini CLI, OpenCode, GitHub Copilot, and `skills.sh`.
