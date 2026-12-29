---
description: Assess a repository for Rust portability, FFI-boundary economics, and honest Keep-vs-Port verdicts.
---

Load the `rust-convert-assess` skill and inspect the target path from `$ARGUMENTS` (defaulting to the current repository `.`). If the optional `rust-convert` CLI is installed, run `rust-convert assess <target>`; otherwise apply the skill's triage rubric directly.

Report:
1. Overall recommendation (`full-hot-path-migration`, `selective-migration`, `do-not-convert`, or `already-rust`).
2. Units worth converting (`port-hot-path`, `port-batch-ffi`) with wave order and FFI boundary strategy.
3. Units that MUST stay in the host language (`keep-in-host`) or are `blocked`, stating the concrete engineering reason for each.
4. High-severity semantic parity traps and FFI-chatter risks with `file:line` evidence.

Do NOT write Rust code or scaffold crates until the user approves scope.
