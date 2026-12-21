# rust-convert

Zero-dependency Rust binary, Cargo subcommand (`cargo rust-convert`), library crate, and stdio MCP server for selective polyglot-to-Rust migrations.

## Install

```bash
cargo install rust-convert
```

## CLI & Cargo Subcommand Usage

```bash
# Honest Keep-vs-Port triage across 11 languages
rust-convert assess .
cargo rust-convert assess .

# Wave-ordered migration plan
rust-convert plan . -o RUST-MIGRATION-PLAN.md

# Anti-test-weakening & golden fixture gate
rust-convert guard lock .
rust-convert guard verify . --against origin/main

# Byte-level differential oracle
rust-convert oracle --baseline "python3 legacy.py" --candidate "./target/release/app" --cases cases.jsonl --redact

# Zero-dependency stdio MCP server
rust-convert --mcp
```

## Library Usage

```rust
use std::path::Path;
use rust_convert::assess::assess_repository;

let report = assess_repository(Path::new("."));
println!("Recommendation: {}", report.recommendation);
```

Full documentation, coding-agent skills, and multi-harness manifests: https://github.com/TranHoaiPhu/rust-convert
