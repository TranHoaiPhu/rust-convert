---
description: Record a pre-port test baseline or verify zero assertion weakening, test deletion, or fixture tampering.
---

Load the `rust-convert-guard` skill for the target path from `$ARGUMENTS` (defaulting to the current repository `.`).

- Before starting a port: record the base Git commit, test file inventory, strict/weak assertion counts, and golden fixture SHA-256 checksums.
- Before claiming any port complete: inspect `git diff <base-ref> -- <test-and-fixture-paths>` and fail immediately if any strict assertion was weakened, commented out, laundered, or tautologized, tests dropped/skipped/focused, golden fixtures altered, or `unimplemented!`/`todo!`/unannotated `unsafe` introduced.
