import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, "..", "package.json"), "utf8"));

export const TOOL_NAME = pkg.name;
export const DISPLAY_NAME = "Rust Convert";
export const VERSION = pkg.version;
export const REPO_SLUG = "TranHoaiPhu/rust-convert";
export const REPO_URL = `https://github.com/${REPO_SLUG}`;
export const STATE_DIR = ".rust-convert";
export const GUARD_LOCK_FILE = "guard-lock.json";
export const MEMORY_FILE = "memory.json";
export const RULES_MD_FILE = "RULES.md";

export const VERDICTS = Object.freeze({
  PORT_HOT_PATH: "port-hot-path",
  PORT_BATCH_FFI: "port-batch-ffi",
  KEEP_IN_HOST: "keep-in-host",
  BLOCKED: "blocked",
});

export const SEVERITIES = Object.freeze({
  CRITICAL: "critical",
  HIGH: "high",
  MEDIUM: "medium",
  LOW: "low",
});

/**
 * Directories ignored at any depth because they are always VCS metadata, caches, or third-party packages.
 * Ambiguous names like "bin", "build", "out", "target", "dist" are handled contextually in fs-walk.js.
 */
export const ALWAYS_IGNORE_DIRS = new Set([
  ".git",
  ".hg",
  ".svn",
  ".rust-convert",
  "node_modules",
  ".next",
  ".nuxt",
  ".svelte-kit",
  ".venv",
  "venv",
  "__pycache__",
  ".mypy_cache",
  ".pytest_cache",
  ".ruff_cache",
  ".tox",
  "vendor",
  "Pods",
  ".gradle",
  ".idea",
  ".vscode",
  "coverage",
  ".turbo",
  ".cache",
  "third_party",
]);

export const DEFAULT_IGNORE_DIRS = ALWAYS_IGNORE_DIRS;

export const MAX_SCAN_FILE_BYTES = 1024 * 1024;
