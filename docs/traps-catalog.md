# Detection Rules & Semantic Trap Catalog

Reference catalog of the 17 static detection rules built into `rust-convert assess` (`src/analyzer/traps.js`). All rules strip comments (and string/regex literals where appropriate) before matching.

| ID | Severity | Category | Languages | Why It Matters |
| --- | --- | --- | --- | --- |
| `DYNAMIC-CODE` | Critical | `blocker` | Python, TS/JS, Ruby, PHP, Java, C#, PowerShell | `eval`/`exec`/runtime module evaluation cannot be compiled statically into Rust without redesigning dispatch into an explicit enum/trait registry. |
| `PY-JSON-ASCII` | High | `byte-parity` | Python | `json.dumps` defaults to `ensure_ascii=True` (`\ud83d\udd25`), whereas Rust `serde_json` outputs raw UTF-8. Multi-line `ensure_ascii=False` suppresses this rule. |
| `PY-FLOOR-DIV` | High | `numeric-parity` | Python | Python `//` floors toward negative infinity (`-7 // 2 == -4`, `-7 % 2 == 1`); Rust truncates toward zero (`-7 / 2 == -3`, `-7 % 2 == -1`). |
| `ALREADY-COMPILED` | High | `keep-signal` | Python | Numba, Cython, PyTorch, JAX, and vectorized NumPy already run native machine/CUDA code; rewriting to Rust rarely beats existing kernels. |
| `JS-UTF16-INDEX` | High | `byte-parity` | TS/JS | JS indexes strings by UTF-16 code units; Rust indexes by UTF-8 bytes and panics on invalid char boundaries. Astral emoji shift offsets. |
| `REGEX-BACKREF` | High | `dependency-parity` | Polyglot | Rust's linear-time `regex` crate rejects lookarounds and backreferences; requires `fancy-regex` or an explicit parser. |
| `FFI-CHATTER-STREAM` | High | `ffi-economics` | Polyglot | Per-token / per-chunk streaming loops across FFI multiply marshalling and GIL/V8 overhead; migrate the cohesive hot path or keep in host. |
| `RAW-POINTERS` | High | `safety-parity` | C/C++ | Manual allocation, aliasing, `volatile`, and inline `asm` require safe Rust ownership redesign and boundary-only `unsafe` with `// SAFETY:`. |
| `PY-BANKER-ROUND` | Medium | `numeric-parity` | Python | Python `round()` rounds halves to even (`round(2.5) == 2`); Rust `f64::round()` rounds halves away from zero. Use `f64::round_ties_even()`. |
| `PY-BIGINT` | Medium | `numeric-parity` | Python | Arbitrary-precision Python integers never overflow; Rust `i64`/`u64` wraps or panics (ignores `**kwargs` unpacking). |
| `DYNAMIC-ATTR` | Medium | `type-parity` | Python | `setattr`/`delattr` indicates dynamic attribute assignment; lowers portability score without blocking an entire module. |
| `JS-LOOSE-COERCION` | Medium | `type-parity` | TS/JS | Loose equality (`==`, `!=`) coerces mixed types silently; strict Rust types reject or diverge. |
| `ORDERED-MAP` | Medium | `byte-parity` | Python, TS/JS, Ruby, PHP | Rust `HashMap` randomizes iteration order; use `indexmap::IndexMap` or `BTreeMap` wherever keys reach output. |
| `GLOBAL-STATE` | Medium | `architecture` | Polyglot | Module singletons and environment mutations split across FFI cause dual-state drift. |
| `ORM-CRUD-GLUE` | Medium | `keep-signal` | Polyglot | I/O-bound ORM CRUD code waits on the database; converting to Rust adds maintenance overhead with minimal latency impact. |
| `TIME-RANDOM` | Low | `oracle-determinism` | Polyglot | Unpinned clocks and RNGs break differential oracle replay unless injected or seeded. |
| `FLOAT-MATH` | Low | `numeric-parity` | Polyglot | Transcendental `libm` and FMA rounding differ by 1-2 ULPs across runtimes; agree on exact vs `--float-tolerance` in an ADR. |
