# Contributing to rust-convert

Thank you for contributing. Keep changes small, deterministic, and backed by tests.

## Requirements

- Node.js 20+
- Zero runtime dependencies in `package.json`

## Development Workflow

```bash
npm run validate    # Verify all 8 harness manifests, assets, hooks, and SKILL.md compliance
npm test            # Run the full node:test suite
npm run self-check  # Verify guard hygiene on the repository itself
npm run check       # Run all three gates
```

## Guidelines

- Every new semantic trap rule in `src/analyzer/traps.js` must include a positive fixture and a false-positive suppression test.
- Every skill change under `skills/*/SKILL.md` must keep frontmatter descriptions trigger-only (`Use when...`), stay under 500 lines, and preserve valid relative links.
- Keep all eight manifest files in version parity; `npm run validate` enforces this in CI.
