---
description: Lock pre-port test rigor or verify zero assertion weakening, test deletion, or fixture tampering.
---

Load the `rust-convert-guard` skill.

- Before starting a port: run `npx rust-convert guard lock .` to record strict/weak assertion counts and golden fixture SHA-256 hashes.
- Before claiming any port complete: run `npx rust-convert guard verify .` and fail immediately if any strict assertion was downgraded (e.g. `assert_eq!` -> `is_ok()`), test dropped/skipped, golden fixture altered, or `unimplemented!`/`todo!`/unannotated `unsafe` introduced.
