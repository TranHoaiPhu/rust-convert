<p align="center">
  <img src="assets/banner.svg" alt="rust-convert — Polyglot Rust Migration Triage, 3-Loop Differential Oracle, and Anti-Test-Weakening Gate" width="840" />
</p>

<h1 align="center">rust-convert</h1>

<p align="center">
  <strong>Zero-dependency polyglot Rust migration triage, FFI-boundary analyzer, anti-test-weakening guard, and 3-loop privacy-preserving differential oracle for Claude Code, Pi Coding Agent, Antigravity, Codex CLI, Cursor, Gemini CLI, OpenCode, and GitHub Copilot.</strong>
</p>

<p align="center">
  <a href="https://github.com/TranHoaiPhu/rust-convert/actions/workflows/ci.yml"><img src="https://github.com/TranHoaiPhu/rust-convert/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://www.npmjs.com/package/rust-convert"><img src="https://img.shields.io/npm/v/rust-convert?color=ea580c" alt="npm version" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-ea580c" alt="MIT License" /></a>
  <img src="https://img.shields.io/badge/node-%3E%3D20-ea580c" alt="Node.js >= 20" />
  <img src="https://img.shields.io/badge/dependencies-0-ea580c" alt="Zero Dependencies" />
</p>

<p align="center">
  <a href="#install">Install</a> &ensp;&middot;&ensp;
  <a href="#cli-quickstart">CLI Quickstart</a> &ensp;&middot;&ensp;
  <a href="#3-loop-verification-architecture">3-Loop Verification</a> &ensp;&middot;&ensp;
  <a href="docs/harnesses.md">Supported Harnesses</a> &ensp;&middot;&ensp;
  <a href="docs/traps-catalog.md">Semantic Trap Catalog</a>
</p>

---

## Why `rust-convert`?

Migrating a production Python, TypeScript, Go, Java, Ruby, PHP, C#, or C/C++ codebase to Rust rarely fails because writing Rust syntax is hard. It fails in three recurring systems-engineering traps:

1. **Rewriting the wrong layers:** Teams burn weeks porting React UI, I/O-bound ORM CRUD glue, or PyTorch/Numba kernels that already execute native C/CUDA/LLVM code—while breaking production velocity.
2. **Chatty per-item FFI boundaries:** Bridging an inner parser across PyO3, napi-rs, or cgo inside a hot streaming loop bounces across the boundary on every token, erasing CPU gains and adding latency.
3. **Green unit tests hiding production divergence:** When coding agents port code and edit tests together, assertions quietly weaken (`assert_eq!(rust_bytes, python_bytes)` -> `assert!(res.is_ok())`), and subtle byte differences—such as Python `json.dumps` (`ensure_ascii=True` -> `\ud83d\udd25`) vs Rust `serde_json` (raw UTF-8), Python `round(2.5) == 2` vs Rust `3.0`, or `-7 // 2 == -4` vs `-3`—slip straight into production.

**`rust-convert`** solves all three with a **zero-dependency Node.js CLI** plus **six disciplined coding-agent skills** and **four isolated fresh-eyes reviewer personas**:

- **Honest Keep-vs-Port triage (`assess`):** Classifies every unit into `port-hot-path`, `port-batch-ffi`, `keep-in-host`, or `blocked` with concrete `file:line` evidence.
- **Anti-Test-Weakening Gate (`guard`):** Locks strict assertion counts and golden fixture SHA-256 hashes before porting starts and hard-fails CI if assertions weaken, tests drop/skip, fixtures mutate, or stubs/unannotated `unsafe` appear.
- **3-Loop Differential Oracle (`oracle` + `memory`):** Compares legacy baseline vs Rust candidate (CLI or HTTP shadow) at byte level, auto-classifies silent traps (`JSON_ASCII_ESCAPE_MISMATCH`, `JSON_KEY_ORDER_MISMATCH`, `LINE_ENDING_MISMATCH`), supports **`--redact` zero-payload-read mode**, and records permanent Loop-3 rules injected automatically into future sessions.

> **Core rule:** Code generation is cheap. Honest scope selection and byte-level differential verification are the real bottleneck.

---

## Install

Use `rust-convert` natively in your coding agent, via `skills.sh`, or directly with `npx`.

### Claude Code

```bash
claude plugin marketplace add TranHoaiPhu/rust-convert
claude plugin install rust-convert@rust-convert
```

### Pi Coding Agent (`pi.dev/packages`)

Includes 5 native Pi extension tools (`rust_convert_assess`, `rust_convert_plan`, `rust_convert_guard`, `rust_convert_oracle`, `rust_convert_memory`), 3 TUI slash commands (`/rust-convert-assess`, `/rust-convert-plan`, `/rust-convert-guard`), prompt templates, and all six skills:

```bash
# Install from npm
pi install npm:rust-convert

# Or install directly from GitHub
pi install git:github.com/TranHoaiPhu/rust-convert

# Try once without adding to settings
pi -e npm:rust-convert
```

### Antigravity

```bash
agy plugin install https://github.com/TranHoaiPhu/rust-convert
```

### OpenAI Codex CLI

```bash
codex plugin marketplace add TranHoaiPhu/rust-convert
codex plugin add rust-convert@rust-convert
```

### Gemini CLI

```bash
gemini extensions install https://github.com/TranHoaiPhu/rust-convert
```

### Vercel Agent Skills (`skills.sh`)

```bash
npx skills add TranHoaiPhu/rust-convert
```

### Multi-Harness CLI Installer (Cursor, OpenCode, GitHub Copilot, `.agents/skills`)

```bash
# Install skills into the current project (.agents/skills by default)
npx rust-convert install

# Target specific harnesses (agents, claude, antigravity, cursor, codex, gemini, opencode, copilot, pi, all)
npx rust-convert install --agent cursor --agent opencode --scope project

# List every supported harness and native install command
npx rust-convert install --list
```

See [docs/harnesses.md](docs/harnesses.md) for the complete support matrix.

---

## CLI Quickstart

Zero runtime dependencies. Requires Node.js 20+ (no Rust toolchain needed to assess, plan, lock tests, or run polyglot oracles).

```bash
# 1. Assess any repository (Python, TS/JS, Go, Java, Kotlin, C/C++, C#, Ruby, PHP, Swift, PowerShell)
npx rust-convert assess .

# 2. Generate a wave-ordered migration plan + Keep-in-Host ledger + crate matrix
npx rust-convert plan . -o RUST-MIGRATION-PLAN.md

# 3. Lock pre-port test assertion counts and golden fixture SHA-256 hashes
npx rust-convert guard lock .

# 4. Run CLI differential oracle with byte-offset fingerprinting and privacy redaction
npx rust-convert oracle \
  --baseline "python3 legacy/cli.py" \
  --candidate "./target/release/app" \
  --cases ./oracle/cases.jsonl \
  --redact

# 5. Run HTTP shadow differential oracle (zero-payload-read mode)
npx rust-convert oracle --http \
  --baseline-url http://127.0.0.1:8000 \
  --candidate-url http://127.0.0.1:8001 \
  --cases ./oracle/http-cases.jsonl \
  --redact

# 6. Verify zero assertion weakening, dropped/skipped tests, or fixture edits
npx rust-convert guard verify .

# 7. Persist a Loop-3 engineering rule for every future coding-agent session
npx rust-convert memory add . \
  --rule "Match Python json.dumps ensure_ascii=True surrogate escaping in tool payloads" \
  --category byte-parity \
  --trap PY-JSON-ASCII
```

### Example `assess` Output

```text
rust-convert assess v1.0.0
Target: /workspace/api-service
Recommendation: selective-migration (14ms)
Languages: python(12), typescript(8)
Units: 5 total | port-hot-path: 1 | port-batch-ffi: 1 | keep-in-host: 2 | blocked: 1
Start here: src/tokenizer, src/stream_router

Unit Verdicts:
  [PORT-HOT-PATH] wave=1 src/stream_router (python, 420 LOC, density=6.4, score=70/100, tests=3)
    Strategy: full-hot-path (standalone binary / axum or clap front-door)
    Why:      Contains per-token/per-item streaming loops where fine-grained FFI crossings destroy latency.
    Boundary: Migrate the full hot path (input -> processing -> output) behind a strangler front-door or coarse boundary. Never cross FFI per token/chunk.
    Traps:    FFI-CHATTER-STREAM(3), PY-JSON-ASCII(2)
  [KEEP-IN-HOST] wave=1 src/embeddings (python, 180 LOC, density=1.2, score=25/100, tests=1)
    Strategy: keep-in-host
    Why:      Already executes compiled native kernels (Numba/Cython/PyTorch/JAX/NumPy C-ops); Rust speedup is usually negligible.
  [BLOCKED] wave=1 src/plugin_loader (python, 95 LOC, density=0.8, score=15/100, tests=1)
    Strategy: refactor-before-port
    Why:      Uses dynamic code execution or runtime monkeypatching (eval/exec/reflection).
```

---

## 3-Loop Verification Architecture

| Loop | Command / Mechanism | What It Guarantees |
| --- | --- | --- |
| **Loop 1: Inner Sandbox (<1s)** | `npx rust-convert oracle` | Deterministic local byte-level comparison grouping mismatches into ranked `distinctDifferences` clusters (`JSON_ASCII_ESCAPE_MISMATCH`, `JSON_KEY_ORDER_MISMATCH`, `RAW_BYTE_MISMATCH`). |
| **Loop 2: Outer Shadow (`--redact`)** | `npx rust-convert oracle --http --redact` | Privacy-preserving replay against live/shadow baselines: never exposes raw payloads, logging only SHA-256 case prefixes, `firstDiffByte`, lengths, and trap classes. |
| **Loop 3: Permanent Memory** | `npx rust-convert memory add` + `hooks/session-context.js` | Every PR review finding and production parity fix becomes a durable rule in `.rust-convert/RULES.md` automatically loaded at session startup. |

---

## Agent Skills, Slash Commands & Reviewer Personas

| Skill | Slash Command | Trigger / Responsibility |
| --- | --- | --- |
| [`rust-convert-assess`](skills/rust-convert-assess/SKILL.md) | `/rust-convert:assess` | Honest Keep-vs-Port triage, FFI crossing economics, and hard-gate against premature code generation. |
| [`rust-convert-plan`](skills/rust-convert-plan/SKILL.md) | `/rust-convert:plan` | Wave-ordered migration roadmap, Keep-in-Host ledger, crate substitution matrix, equivalence contract, and kill-switch design. |
| [`rust-convert-port`](skills/rust-convert-port/SKILL.md) | — | Faithful-first Rust translation with [language trap reference](skills/rust-convert-port/references/semantic-traps.md), zero silent `unwrap()`, and optional `rust-anything` interop. |
| [`rust-convert-oracle`](skills/rust-convert-oracle/SKILL.md) | `/rust-convert:oracle` | 3-loop differential verification, `--redact` zero-payload-read diagnosis, and Loop-3 memory capture. |
| [`rust-convert-guard`](skills/rust-convert-guard/SKILL.md) | `/rust-convert:guard` | Iron-law prohibition against weakening assertions, deleting/skipping tests, or editing golden fixtures. |
| [`rust-convert-cutover`](skills/rust-convert-cutover/SKILL.md) | `/rust-convert:cutover` | Verification-before-completion gate: `guard verify`, `cargo clippy -D warnings`, oracle parity, end-to-end benchmarks with bridge cost, and rollback proof. |

Read-only fresh-eyes reviewer personas under `agents/`: [`portability-skeptic.md`](agents/portability-skeptic.md), [`semantic-parity-auditor.md`](agents/semantic-parity-auditor.md), [`test-integrity-reviewer.md`](agents/test-integrity-reviewer.md), and [`ffi-boundary-architect.md`](agents/ffi-boundary-architect.md).

---

## GitHub Actions CI Integration

```yaml
name: Rust Migration Integrity Gate
on: [push, pull_request]

jobs:
  rust-convert-guard:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: "22"
      - name: Verify zero assertion weakening or fixture tampering
        run: npx rust-convert guard verify .
```

## License

MIT © [Tran Hoai Phu](https://github.com/TranHoaiPhu)
