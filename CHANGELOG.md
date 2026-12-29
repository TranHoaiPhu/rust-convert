# Changelog

All notable changes to `rust-convert` are documented in this file.

## [1.1.1] - 2026-12-29

### Added
- Self-contained pure-Markdown Claude Directory community plugin bundle at `plugins/rust-convert/` (6 skills, 5 slash commands, 4 read-only reviewer agents, and 512x512 PNG icon).
- Cross-runtime `python -m rust_convert` CLI entrypoint (`python/src/rust_convert/__main__.py`).
- `@module` JSDoc headers across all 7 JSR entrypoints plus JSR export, workflow tag trigger, and community-bundle checks in `doctor`.

### Fixed
- Rust crate parity: deleted test/fixture detection (`TEST_FILE_DELETED`, `FIXTURE_DELETED`), cross-runtime Node `guard-lock.json` fixture compatibility, `--against <git-ref>`, `--stderr`/`--repeat`/`--json` CLI flags, and MCP `Content-Length` + NDJSON framing with tool annotations.
- Python package parity: Node `guard-lock.json` fixture object compatibility plus MCP `Content-Length` + NDJSON framing and full `run_diff_oracle` / `evidence` arguments.
- Restricted `release.yml` and `publish-registries.yml` tag triggers to semver `"v*.*.*"` so floating major tag updates (`v1`) do not fail `Release`.

## [1.1.0] - 2026-12-21

### Added
- Zero-dependency JSON-RPC 2.0 stdio MCP server (`rust-convert --mcp` / `rust-convert mcp`) with protocol version negotiation (`2025-11-25`, `2025-06-18`, `2025-03-26`, `2024-11-05`), NDJSON and `Content-Length` framing, and 5 tools (`assess_rust_portability`, `plan_rust_migration`, `verify_test_guard`, `run_diff_oracle`, `manage_memory_rules`).
- Official MCP Registry (`server.json`, `package.json` `mcpName`), Glama (`glama.json`), Smithery (`smithery.yaml`), `.mcp.json`, `mcp.json`, and full Cursor Marketplace metadata in `.cursor-plugin/plugin.json`.
- Composite GitHub Action (`action.yml`) with `$GITHUB_STEP_SUMMARY` reporting for `guard` and `assess` modes, plus `.pre-commit-hooks.yaml` and terminal preview (`assets/demo.svg`).
- Native multi-registry distributions: pure-Python zero-dependency PyPI package (`python/`), pure-Rust zero-dependency `crates.io` library + `rust-convert` & `cargo-rust-convert` binaries (`rust/`), JSR manifest (`jsr.json`), Homebrew tap formula (`TranHoaiPhu/homebrew-tap`), and SHA-pinned GitHub Actions OIDC release workflows.

## [1.0.0] - 2026-12-07

### Added
- Zero-dependency polyglot repository assessment engine (`rust-convert assess`) supporting 11 source ecosystems with `port-hot-path`, `port-batch-ffi`, `keep-in-host`, and `blocked` verdicts, Tarjan SCC cycle detection, O(N) stem-indexed dependency resolution, and contextual build-output exclusions.
- 17 comment- and literal-aware static detection rules covering FFI streaming boundaries, semantic parity traps (`PY-JSON-ASCII`, `PY-FLOOR-DIV`, `PY-BANKER-ROUND`, `JS-UTF16-INDEX`, `REGEX-BACKREF`), already-compiled native kernels, ORM glue, and dynamic evaluation blockers.
- Wave-ordered migration planner (`rust-convert plan`) with Keep-in-Host ledger, dependency-to-crate substitution matrix, and 3-loop verification blueprint.
- Comment-aware, balanced-parenthesis anti-test-weakening gate (`rust-convert guard lock` / `verify`) supporting `--against <git-ref>`, streaming raw/CRLF-normalized fixture hashing (unlimited size and binary-safe), and detection of commented-out assertions, `.is_ok(), true` laundering, tautologies, `#[cfg(any())]`, `xfail`/`skipif`/`.only`, stubs, and unannotated `unsafe`.
- CLI (sync + non-blocking async) and HTTP differential oracle (`rust-convert oracle`) with an exact RFC 8259 JSON tokenizer preserving int64 and `1.0` vs. `1` lexemes, manual HTTP redirects, header parity checks, `--stderr`, `--scrub`, `--repeat` median timing, per-case timeout/spawn resilience, and `--redact` privacy mode.
- Loop-3 memory rule ledger (`rust-convert memory`) synced to `.rust-convert/memory.json` and `.rust-convert/RULES.md`, injected via non-blocking `hooks/session-context.js` in Claude Code (`hookSpecificOutput`), Antigravity (`injectSteps` via `hooks.json`), and Cursor (`additional_context`) JSON schemas.
- Six engineering skills, four read-only reviewer personas, five slash commands, runnable `examples/polyglot-service` fixture, and multi-harness packaging for Claude Code, Pi Coding Agent (`pi.dev`), Antigravity, Codex CLI, Cursor, Gemini CLI, OpenCode, GitHub Copilot, and `skills.sh`.
