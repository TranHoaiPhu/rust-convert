---
description: Run byte-level differential parity verification between legacy baseline and Rust candidate (CLI or HTTP shadow).
---

Load the `rust-convert-oracle` skill and execute differential parity verification for `$ARGUMENTS` against the repository's golden cases. If the optional `rust-convert` CLI is installed, run `rust-convert oracle` (use `--redact` whenever payloads may contain customer or production data).

Report:
1. Exact parity count (`matched/total` and percentage) and timing ratio.
2. Ranked distinct difference clusters (largest bug class first) with trap classification (`JSON_ASCII_ESCAPE_MISMATCH`, `JSON_KEY_ORDER_MISMATCH`, `RAW_BYTE_MISMATCH`, etc.).
3. Next concrete fix in the Rust port—never suggest editing golden cases to turn a failing oracle green.
