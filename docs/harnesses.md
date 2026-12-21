# Supported Coding-Agent Harnesses & Registries

`rust-convert` ships one canonical set of skills (`skills/`), read-only reviewer agents (`agents/`), slash commands (`commands/`), session hooks (`hooks/`), standing rules (`rules/AGENTS.md`), zero-dependency stdio MCP server (`rust-convert --mcp`), and multi-registry CLIs (Node.js, Python, Rust, Homebrew, JSR).

## Support Matrix

| Harness / Ecosystem | Manifest / Format | Install Command | Native Capabilities |
| --- | --- | --- | --- |
| **Claude Code** | `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`, `.mcp.json`, `hooks/hooks.json`, `commands/`, `agents/`, `skills/` | `claude plugin marketplace add TranHoaiPhu/rust-convert && claude plugin install rust-convert@rust-convert` | Slash commands (`/rust-convert:assess`, `/rust-convert:plan`, `/rust-convert:oracle`, `/rust-convert:guard`, `/rust-convert:cutover`), SessionStart memory hook, stdio MCP server, reviewer agents, all 6 skills. |
| **Pi Coding Agent (`pi.dev`)** | `package.json` (`pi-package`, `pi.extensions`, `pi.skills`, `pi.prompts`) + `extensions/pi-rust-convert.js` | `pi install npm:rust-convert` or `pi install git:github.com/TranHoaiPhu/rust-convert` | 5 native tools (`rust_convert_assess`, `rust_convert_plan`, `rust_convert_guard`, `rust_convert_oracle`, `rust_convert_memory`), 3 TUI commands, prompt templates, and all 6 skills. |
| **Antigravity** | `plugin.json`, `hooks.json`, `mcp.json`, `mcp_config.json`, `rules/AGENTS.md`, `skills/`, `agents/` | `agy plugin install https://github.com/TranHoaiPhu/rust-convert` | Progressive skill discovery, standing migration rules, native MCP server, SessionStart hook, and isolated reviewer personas. |
| **OpenAI Codex CLI** | `.codex-plugin/plugin.json`, `.agents/plugins/marketplace.json`, `.mcp.json`, `skills/` | `codex plugin marketplace add TranHoaiPhu/rust-convert && codex plugin add rust-convert@rust-convert` | Native plugin marketplace discovery, MCP server, and bundled skills. |
| **Cursor** | `.cursor-plugin/plugin.json`, `.mcp.json`, `skills/` | `npx rust-convert install --agent cursor` | Skills in `.cursor/skills/` plus native MCP server configuration. |
| **Gemini CLI** | `gemini-extension.json`, `GEMINI.md`, `skills/` + topic `gemini-cli-extension` | `gemini extensions install https://github.com/TranHoaiPhu/rust-convert` | Auto-indexed on `geminicli.com/extensions`; loads `GEMINI.md` context plus bundled skills. |
| **MCP Registry / Glama / Smithery** | `server.json`, `glama.json`, `smithery.yaml`, `package.json` (`mcpName`) | `npx -y rust-convert --mcp` | JSON-RPC 2.0 stdio MCP server exposing 5 read-only/idempotent migration and verification tools. |
| **Vercel `skills.sh`** | Agent Skills Standard (`skills/*/SKILL.md`) | `npx skills add TranHoaiPhu/rust-convert` | Cross-agent standard installation into `.agents/skills/`. |
| **OpenCode** | `.opencode/skills/` | `npx rust-convert install --agent opencode` | Project or user skill installation. |
| **GitHub Copilot** | `.github/skills/` | `npx rust-convert install --agent copilot` | Workspace skill discovery. |
| **GitHub Actions & `pre-commit`** | `action.yml`, `.pre-commit-hooks.yaml` | `uses: TranHoaiPhu/rust-convert@v1` | Automated PR gate (`guard verify --against origin/main`) and `$GITHUB_STEP_SUMMARY` reports. |
| **Package Registries** | npm, PyPI (`python/`), crates.io (`rust/`), JSR (`jsr.json`), Homebrew (`TranHoaiPhu/homebrew-tap`) | `npx rust-convert`, `uvx rust-convert`, `cargo install rust-convert`, `brew install TranHoaiPhu/tap/rust-convert`, `deno add jsr:@tranhoaiphu/rust-convert` | Zero runtime dependencies across Node.js 20+, Python 3.10+, and Rust. |

## Non-Invasive Installation Guarantee

`npx rust-convert install` writes strictly into the selected harness's skills directory. It never modifies editor settings, shell profiles, or existing `AGENTS.md` files. Pass `--dry-run` first to preview every target path.

## Manifest Parity Validation

```bash
npm run validate
```

`rust-convert doctor` verifies JSON validity, name/version parity across all plugin and registry manifests (`package.json`, `plugin.json`, `server.json`, `jsr.json`, `python/pyproject.toml`, `rust/Cargo.toml`, and harness manifests), Pi resource paths, local SVG/icon paths, `hooks/hooks.json`, `.mcp.json`, YAML frontmatter and 500-line budgets on every `SKILL.md`, and relative Markdown links.
