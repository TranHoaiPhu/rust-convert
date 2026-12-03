# Supported Coding-Agent Harnesses

`rust-convert` ships one canonical set of skills (`skills/`), read-only reviewer agents (`agents/`), slash commands (`commands/`), session hooks (`hooks/`), standing rules (`rules/AGENTS.md`), and zero-dependency CLI (`bin/rust-convert.js`) across every supported coding-agent ecosystem.

## Support Matrix

| Harness / Ecosystem | Manifest / Format | Install Command | Native Capabilities |
| --- | --- | --- | --- |
| **Claude Code** | `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`, `hooks/hooks.json`, `commands/`, `agents/`, `skills/` | `claude plugin marketplace add TranHoaiPhu/rust-convert && claude plugin install rust-convert@rust-convert` | Slash commands (`/rust-convert:assess`, `/rust-convert:plan`, `/rust-convert:oracle`, `/rust-convert:guard`, `/rust-convert:cutover`), SessionStart memory hook, reviewer agents, all 6 skills. |
| **Pi Coding Agent (`pi.dev`)** | `package.json` (`pi-package`, `pi.extensions`, `pi.skills`, `pi.prompts`) + `extensions/pi-rust-convert.js` | `pi install npm:rust-convert` or `pi install git:github.com/TranHoaiPhu/rust-convert` | 5 native tools (`rust_convert_assess`, `rust_convert_plan`, `rust_convert_guard`, `rust_convert_oracle`, `rust_convert_memory`), 3 TUI commands, prompt templates, and all 6 skills. |
| **Antigravity** | `plugin.json`, `rules/AGENTS.md`, `skills/`, `agents/` | `agy plugin install https://github.com/TranHoaiPhu/rust-convert` | Progressive skill discovery, standing migration rules, and isolated reviewer personas. |
| **OpenAI Codex CLI** | `.codex-plugin/plugin.json`, `.agents/plugins/marketplace.json`, `skills/` | `codex plugin marketplace add TranHoaiPhu/rust-convert && codex plugin add rust-convert@rust-convert` | Native plugin marketplace discovery and bundled skills. |
| **Cursor** | `.cursor-plugin/plugin.json`, `skills/` | `npx rust-convert install --agent cursor` | Copies skills cleanly into `.cursor/skills/` (project) or `~/.cursor/skills/` (user). |
| **Gemini CLI** | `gemini-extension.json`, `GEMINI.md`, `skills/` | `gemini extensions install https://github.com/TranHoaiPhu/rust-convert` | Loads `GEMINI.md` context plus bundled skills. |
| **Vercel `skills.sh`** | Agent Skills Standard (`skills/*/SKILL.md`) | `npx skills add TranHoaiPhu/rust-convert` | Cross-agent standard installation into `.agents/skills/`. |
| **OpenCode** | `.opencode/skills/` | `npx rust-convert install --agent opencode` | Project or user skill installation. |
| **GitHub Copilot** | `.github/skills/` | `npx rust-convert install --agent copilot` | Workspace skill discovery. |
| **CI / Standalone Shell** | npm CLI (`bin/rust-convert.js`) | `npx rust-convert assess .` / `npx rust-convert guard verify .` | Zero dependencies on Linux, macOS, and Windows (Node.js 20+). |

## Non-Invasive Installation Guarantee

`npx rust-convert install` writes strictly into the selected harness's skills directory. It never modifies editor settings, shell profiles, or existing `AGENTS.md` files. Pass `--dry-run` first to preview every target path.

## Manifest Parity Validation

```bash
npm run validate
```

`rust-convert doctor` verifies JSON validity, name/version parity across all eight manifests, Pi resource paths, local SVG/icon paths, `hooks/hooks.json`, YAML frontmatter and 500-line budgets on every `SKILL.md`, and relative Markdown links.
