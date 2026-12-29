---
description: Run byte-level differential parity verification between legacy baseline and Rust candidate.
---

Load the `rust-convert-oracle` skill and run byte-level differential parity verification for `$ARGUMENTS` against the repository's deterministic golden and integration test cases (using redacted structural metadata whenever payloads are sensitive).

Report:
1. Exact parity count (`matched/total` and percentage) and timing ratio.
2. Ranked distinct difference clusters (largest bug class first) with trap classification (`JSON_ASCII_ESCAPE_MISMATCH`, `JSON_KEY_ORDER_MISMATCH`, `JSON_NUMERIC_FORMAT_MISMATCH`, `RAW_BYTE_MISMATCH`, etc.).
3. Next concrete fix in the Rust port—never suggest editing golden cases to turn a failing check green.
