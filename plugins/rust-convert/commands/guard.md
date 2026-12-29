---
description: Lock pre-port test rigor or verify zero assertion weakening, test deletion, or fixture tampering.
---

Load the `rust-convert-guard` skill for the target path from `$ARGUMENTS` (defaulting to the current repository `.`).

- Before starting a port: run `rust-convert guard lock <target>` (if the optional CLI is installed) or record baseline test file hashes, strict/weak assertion counts, and golden fixture SHA-256 hashes.
- Before claiming any port complete: run `rust-convert guard verify <target>` (or `--against origin/main` in CI) or manually audit test diffs and fixture hashes, and fail immediately if any strict assertion was weakened, commented out, laundered, or tautologized, tests dropped/skipped/focused, golden fixtures altered, or `unimplemented!`/`todo!`/unannotated `unsafe` introduced.
