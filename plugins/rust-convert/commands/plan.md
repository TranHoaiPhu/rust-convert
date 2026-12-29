---
description: Generate a wave-ordered Rust migration plan with Keep-in-Host ledger, crate substitutions, and 3-loop verification gates.
---

Load the `rust-convert-plan` skill for the target path from `$ARGUMENTS` (defaulting to the current repository `.`). If the optional `rust-convert` CLI is installed, run `rust-convert plan <target>`; otherwise construct the plan sections directly from repository inspection.

Present:
1. Boundary architecture (`strangler-hot-path` vs `coarse-batch-ffi` vs `do-not-convert`) and why alternatives are rejected.
2. Dependency waves and cycle clusters.
3. Explicit Keep-in-Host ledger and Blocked units.
4. Crate substitution matrix (flagging `none` and `unknown` fits).
5. Pre-migration lock (`rust-convert guard lock .` if installed, or baseline test/fixture SHA-256 hashes) and 3-loop oracle strategy.

Stop and obtain explicit user approval before writing any Rust code.
