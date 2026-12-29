---
name: rust-convert-oracle
description: Use when verifying behavioral parity between a legacy implementation and a Rust port, investigating failing byte diffs, or setting up differential corpus validation.
---

# 3-Loop Differential Verification Protocol

Code generation is cheap; **verification is the real bottleneck**. Passing existing unit or integration tests can still hide subtle behavioral divergence on edge-case inputs. Compare the legacy implementation and the Rust candidate byte-for-byte across three local verification loops.

## The 3-Loop Verification Protocol

### Loop 1 — Local Deterministic Corpus

Build a synthetic, deterministic golden corpus (`.jsonl` or test fixtures) covering boundary inputs, error paths, empty/null inputs, negative division/modulo, rounding ties (`-2.5, -0.5, 0.5, 2.5`), non-ASCII/emoji strings, and key ordering. Run both the legacy implementation and the Rust candidate on identical inputs and compare outputs byte-for-byte:

- **Cluster mismatches and fix the largest class first**, sorted by frequency.
- Classify each mismatch explicitly: `JSON_ASCII_ESCAPE_MISMATCH`, `JSON_KEY_ORDER_MISMATCH`, `JSON_NUMERIC_FORMAT_MISMATCH`, `LINE_ENDING_MISMATCH`, `JSON_VALUE_MISMATCH`, or `RAW_BYTE_MISMATCH`.
- Preserve integer and numeric lexeme precision (`9007199254740993` vs. `9007199254740992`, `1.0` vs. `1`).
- Re-run the failing case, then re-run the full corpus after every fix.
- **Stop-loss rule:** If 3 consecutive edits to Rust gain zero additional matching cases, stop editing and report the exact remaining diff cluster to the user—a missing domain rule or equivalence decision is likely required.

### Loop 2 — End-to-End Integration & Redacted Comparison

Compare the legacy path and Rust candidate across realistic synthetic or anonymized local integration fixtures:

- Never require real personal data, credentials, or external network services to verify parity.
- When diagnosing sensitive or anonymized inputs, inspect strictly **structural metadata**: first differing byte offset, baseline vs. candidate byte lengths, salted hashes, structural diff class, and redacted key paths rather than raw payload text.

### Loop 3 — Project Invariant Notes

Whenever you fix a subtle parity bug or receive a code-review correction:

1. Add a permanent regression test case covering the exact edge case.
2. Document the invariant concisely in a user-approved in-repo migration note so future sessions preserve it.

## Never Loosen Verification Silently

Any tolerance that relaxes exact byte parity (float delta, ignored key order, ignored JSON whitespace) requires **explicit user approval** recorded in the migration plan. Never introduce lax comparisons on your own to turn a failing check green.

## Fresh-Eyes Parity Audit

Before moving to cutover, dispatch the read-only `semantic-parity-auditor` reviewer agent to hunt edge cases not yet in the golden corpus.

Next recommended skills: `rust-convert-guard` (confirm zero test tampering), then `rust-convert-cutover`.
