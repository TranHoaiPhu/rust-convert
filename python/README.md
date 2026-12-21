<!-- mcp-name: io.github.TranHoaiPhu/rust-convert -->

# rust-convert

Zero-dependency Python CLI, library, `pre-commit` gate, and stdio MCP server for selective polyglot-to-Rust migrations.

- **Honest Keep-vs-Port triage (`rust-convert assess .`)**: Classifies modules across 11 languages into `port-hot-path`, `port-batch-ffi`, `keep-in-host`, or `blocked`, surfacing chatty per-token FFI traps and semantic mismatches (`PY-JSON-ASCII`, `PY-FLOOR-DIV`, `PY-BANKER-ROUND`, `JS-UTF16-INDEX`, `REGEX-BACKREF`, `ALREADY-COMPILED`, `ORM-CRUD-GLUE`).
- **Wave-ordered planner (`rust-convert plan .`)**: Outputs dependency waves, Keep-in-Host ledger, crate substitutions, and kill-switch rollout gates.
- **Anti-test-weakening guard (`rust-convert guard lock` / `verify`)**: Locks test hashes, strict vs. weak assertion counts, and CRLF-normalized SHA-256 golden fixture hashes; supports `--against origin/main` in CI.
- **Redacted differential oracle (`rust-convert oracle`)**: Compares legacy vs. Rust CLI binaries or HTTP endpoints with exact JSON tokenization (preserving int64 and `1.0` vs. `1` lexemes), byte-offset clustering, and `--redact`.
- **Loop-3 memory ledger & MCP server (`rust-convert --mcp`)**: Records permanent parity invariants and exposes all 5 tools over JSON-RPC 2.0 stdio.

## Quickstart

```bash
uvx rust-convert assess .
uvx rust-convert plan . -o RUST-MIGRATION-PLAN.md
uvx rust-convert guard lock .
uvx rust-convert guard verify . --against origin/main
uvx rust-convert --mcp
```

Or install persistently:

```bash
pip install rust-convert
```

Full documentation, coding-agent skills, and source code: https://github.com/TranHoaiPhu/rust-convert
