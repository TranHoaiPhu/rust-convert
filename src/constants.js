export const TOOL_NAME = "rust-convert";
export const DISPLAY_NAME = "Rust Convert";
export const VERSION = "1.0.0";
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

export const DEFAULT_IGNORE_DIRS = new Set([
  ".git",
  ".hg",
  ".svn",
  ".rust-convert",
  "node_modules",
  "target",
  "dist",
  "build",
  "out",
  ".next",
  ".nuxt",
  ".svelte-kit",
  ".venv",
  "venv",
  "env",
  "__pycache__",
  ".mypy_cache",
  ".pytest_cache",
  ".ruff_cache",
  ".tox",
  "vendor",
  "Pods",
  "bin",
  "obj",
  ".gradle",
  ".idea",
  ".vscode",
  "coverage",
  ".turbo",
  ".cache",
  "third_party",
]);

export const MAX_SCAN_FILE_BYTES = 1024 * 1024;
