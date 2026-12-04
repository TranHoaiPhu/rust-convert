---
description: Lock pre-port test rigor or verify zero assertion weakening, test deletion, or fixture tampering.
---

Load the `rust-convert-guard` skill.

- Before starting a port: run `npx rust-convert guard lock ${ARGUMENTS:-.}` to record test file hashes, strict/weak assertion counts, and golden fixture SHA-256 hashes.
- Before claiming any port complete: run `npx rust-convert guard verify ${ARGUMENTS:-.}` (or `--against origin/main` in CI) and fail immediately if any strict assertion was weakened, commented out, laundered, or tautologized, tests dropped/skipped/focused, golden fixtures altered, or `unimplemented!`/`todo!`/unannotated `unsafe` introduced.
