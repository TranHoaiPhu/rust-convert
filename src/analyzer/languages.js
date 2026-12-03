import path from "node:path";

export const LANGUAGE_SPECS = Object.freeze({
  python: {
    id: "python",
    label: "Python",
    extensions: [".py", ".pyi"],
    bridge: "PyO3 (maturin)",
    wholeAppMode: "standalone binary / axum or clap front-door",
    testPatterns: [/(^|\/)test_[^/]+\.py$/, /_test\.py$/, /(^|\/)tests?\//],
    uiPatterns: [/\/templates\//, /streamlit|gradio|tkinter|PyQt|PySide/i],
  },
  typescript: {
    id: "typescript",
    label: "TypeScript / JavaScript",
    extensions: [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"],
    bridge: "napi-rs / wasm-bindgen",
    wholeAppMode: "standalone binary / axum or clap front-door",
    testPatterns: [/\.(test|spec)\.[cm]?[jt]sx?$/, /(^|\/)(__tests__|tests?)\//],
    uiPatterns: [/\.[jt]sx$/, /(^|\/)(components|pages|views|ui|frontend|web)\//],
  },
  go: {
    id: "go",
    label: "Go",
    extensions: [".go"],
    bridge: "C ABI via cgo (batch only; cgo call overhead is high)",
    wholeAppMode: "standalone binary / HTTP front-door",
    testPatterns: [/_test\.go$/],
    uiPatterns: [],
  },
  java: {
    id: "java",
    label: "Java",
    extensions: [".java"],
    bridge: "JNI / Panama FFM (batch only)",
    wholeAppMode: "standalone service / front-door",
    testPatterns: [/Test\.java$/, /(^|\/)src\/test\//],
    uiPatterns: [/swing|javafx|android\.view/i],
  },
  kotlin: {
    id: "kotlin",
    label: "Kotlin",
    extensions: [".kt", ".kts"],
    bridge: "JNI / UniFFI",
    wholeAppMode: "standalone service / shared Rust core",
    testPatterns: [/Test\.kt$/, /(^|\/)src\/test\//],
    uiPatterns: [/androidx\.compose|android\.view/i],
  },
  c: {
    id: "c",
    label: "C / C++",
    extensions: [".c", ".h", ".cc", ".cpp", ".cxx", ".hpp", ".hh"],
    bridge: "extern \"C\" staticlib / cxx",
    wholeAppMode: "drop-in static/shared library or standalone binary",
    testPatterns: [/(^|\/)tests?\//, /_test\.(c|cc|cpp)$/],
    uiPatterns: [/QWidget|ImGui|SDL_|gtk_/],
  },
  csharp: {
    id: "csharp",
    label: "C#",
    extensions: [".cs"],
    bridge: "P/Invoke (extern \"C\")",
    wholeAppMode: "standalone service / CLI binary",
    testPatterns: [/Tests?\.cs$/, /(^|\/)tests?\//i],
    uiPatterns: [/\.razor$/, /System\.Windows\.Forms|WPF|Maui/i],
  },
  ruby: {
    id: "ruby",
    label: "Ruby",
    extensions: [".rb"],
    bridge: "magnus native extension",
    wholeAppMode: "standalone binary / front-door",
    testPatterns: [/_spec\.rb$/, /_test\.rb$/, /(^|\/)(spec|test)\//],
    uiPatterns: [/app\/views\//, /ActionView/],
  },
  php: {
    id: "php",
    label: "PHP",
    extensions: [".php"],
    bridge: "PHP FFI / ext-php-rs",
    wholeAppMode: "HTTP reverse-proxy front-door",
    testPatterns: [/Test\.php$/, /(^|\/)tests?\//i],
    uiPatterns: [/\.blade\.php$/, /resources\/views\//],
  },
  swift: {
    id: "swift",
    label: "Swift",
    extensions: [".swift"],
    bridge: "UniFFI / C module map",
    wholeAppMode: "shared Rust core library",
    testPatterns: [/Tests?\.swift$/, /(^|\/)Tests\//],
    uiPatterns: [/SwiftUI|UIKit|AppKit/],
  },
  powershell: {
    id: "powershell",
    label: "PowerShell",
    extensions: [".ps1", ".psm1"],
    bridge: "P/Invoke (C ABI)",
    wholeAppMode: "standalone CLI binary",
    testPatterns: [/\.Tests\.ps1$/i],
    uiPatterns: [/System\.Windows\.Forms|PresentationFramework/],
  },
  rust: {
    id: "rust",
    label: "Rust",
    extensions: [".rs"],
    bridge: "native",
    wholeAppMode: "already Rust",
    testPatterns: [/(^|\/)tests\//],
    uiPatterns: [],
  },
});

const EXT_TO_LANG = new Map();
for (const spec of Object.values(LANGUAGE_SPECS)) {
  for (const ext of spec.extensions) {
    EXT_TO_LANG.set(ext, spec.id);
  }
}

export const UI_ONLY_EXTENSIONS = new Set([
  ".css",
  ".scss",
  ".sass",
  ".less",
  ".html",
  ".htm",
  ".vue",
  ".svelte",
  ".astro",
  ".ejs",
  ".hbs",
  ".jinja",
  ".jinja2",
  ".j2",
  ".twig",
  ".blade.php",
  ".razor",
  ".xaml",
]);

/**
 * Curated dependency-to-crate mapping with honest fit grading.
 * Fit values: "good" (mature idiomatic match), "partial" (semantic gaps), "none" (keep in host or redesign).
 */
export const DEPENDENCY_CRATE_MAP = Object.freeze({
  // Python
  fastapi: { crates: "axum + tower + serde", fit: "good", note: "Validate OpenAPI/Pydantic coercion edge cases via shadow diff." },
  flask: { crates: "axum + tower-http", fit: "good", note: "Flask thread-local request globals become explicit extractors." },
  django: { crates: "none (keep web/admin/ORM in Python or split hot path)", fit: "none", note: "Full Django ORM/Admin/Templates has no 1:1 Rust drop-in; isolate hot services only." },
  sqlalchemy: { crates: "sqlx or sea-orm", fit: "partial", note: "Lazy loading and unit-of-work identity maps differ; explicit queries required." },
  pydantic: { crates: "serde + garde/validator", fit: "partial", note: "Pydantic coerces loose input types by default; serde is strict unless custom deserializers are written." },
  requests: { crates: "reqwest", fit: "good", note: "Check default redirect, proxy, and timeout policies." },
  httpx: { crates: "reqwest", fit: "good", note: "Verify HTTP/2 and connection pool parity." },
  aiohttp: { crates: "reqwest / hyper / axum", fit: "good", note: "Async task cancellation differs between asyncio and tokio." },
  click: { crates: "clap", fit: "good", note: "Match exit codes and help formatting if CLI contract is strict." },
  typer: { crates: "clap", fit: "good", note: "Match arg parsing and env-var fallback order." },
  regex: { crates: "fancy-regex (if lookaround/backref) or regex", fit: "partial", note: "Python regex supports lookarounds and backreferences; Rust regex crate does not." },
  numpy: { crates: "keep in Python (already C/SIMD) or ndarray/faer for custom kernels", fit: "partial", note: "Vectorized NumPy already executes compiled C/BLAS; porting often yields no speedup." },
  pandas: { crates: "polars", fit: "partial", note: "Null semantics, index alignment, and string handling differ from pandas." },
  torch: { crates: "keep in host (C++/CUDA already compiled)", fit: "none", note: "PyTorch kernels already run in C++/CUDA; only port Python pre/post-processing hot loops." },
  tensorflow: { crates: "keep in host (C++/CUDA already compiled)", fit: "none", note: "Do not rewrite ML framework internals; target CPU-bound orchestration only." },
  numba: { crates: "keep in host (already LLVM JIT compiled)", fit: "none", note: "Already native machine code; benchmark before considering Rust." },
  cython: { crates: "keep or replace only for safety/maintainability", fit: "partial", note: "Already compiled C extension; speed gains are usually modest." },
  cryptography: { crates: "ring / rustls / aes-gcm", fit: "good", note: "Verify exact padding, key encoding, and constant-time checks." },
  pyyaml: { crates: "serde_yml / yaml-rust2", fit: "partial", note: "YAML 1.1 booleans (yes/no/on/off) and anchors behave differently." },
  orjson: { crates: "serde_json", fit: "good", note: "Check float formatting, dict key order, and ensure_ascii behavior." },
  jinja2: { crates: "minijinja / tera", fit: "partial", note: "Custom Python filters and undefined-variable semantics need explicit tests." },
  celery: { crates: "apalis / lapin / custom tokio worker", fit: "partial", note: "Broker protocol and retry serialization differ." },
  // JS / TS
  express: { crates: "axum + tower-http", fit: "good", note: "Middleware execution order and error handler signatures need parity tests." },
  fastify: { crates: "axum + tower-http", fit: "good", note: "Schema coercion rules differ from serde strict typing." },
  hono: { crates: "axum", fit: "good", note: "Route matching precedence and header casing must be verified." },
  react: { crates: "keep in TS/JS", fit: "none", note: "Frontend UI should stay in TypeScript; only extract heavy pure compute to WASM if profiled." },
  "react-dom": { crates: "keep in TS/JS", fit: "none", note: "DOM rendering belongs in host JS/TS." },
  next: { crates: "keep UI/SSR in TS; port heavy API/compute workers only", fit: "none", note: "Next.js routing/RSC is tightly coupled to Node/Edge JS." },
  vue: { crates: "keep in TS/JS", fit: "none", note: "UI layer stays in host." },
  svelte: { crates: "keep in TS/JS", fit: "none", note: "UI layer stays in host." },
  prisma: { crates: "sqlx / sea-orm", fit: "partial", note: "Prisma query engine is already Rust under the hood; rewriting CRUD glue rarely pays off." },
  typeorm: { crates: "sqlx / sea-orm", fit: "partial", note: "ActiveRecord/decorator patterns do not map cleanly to idiomatic Rust." },
  zod: { crates: "serde + validator", fit: "partial", note: "Match custom transforms and exact validation error structures." },
  axios: { crates: "reqwest", fit: "good", note: "Verify interceptor and status-code throw semantics." },
  lodash: { crates: "std iterators + itertools", fit: "good", note: "Watch JS truthiness and sparse-array edge cases." },
  commander: { crates: "clap", fit: "good", note: "Verify flag aliases and exit codes." },
  yargs: { crates: "clap", fit: "good", note: "Verify camelCase coercion and negated `--no-*` flags." },
  chalk: { crates: "owo-colors / anstyle", fit: "good", note: "Match NO_COLOR / TTY detection." },
  glob: { crates: "globset / walkdir", fit: "good", note: "Check symlink and hidden-file defaults." },
  "js-yaml": { crates: "serde_yml", fit: "partial", note: "Check duplicate keys and YAML 1.1/1.2 parsing." },
  moment: { crates: "jiff / chrono", fit: "partial", note: "Locale formatting and loose date parsing need explicit fixtures." },
  dayjs: { crates: "jiff / chrono", fit: "partial", note: "Timezone and DST boundary handling must be pinned in tests." },
  ws: { crates: "tokio-tungstenite", fit: "good", note: "Check ping/pong timeouts and close-frame codes." },
  // Go / Java / Ruby / PHP / C#
  gin: { crates: "axum", fit: "good", note: "Go is already compiled; port only for GC tail-latency or memory reduction." },
  echo: { crates: "axum", fit: "good", note: "Benchmark p99 latency and RSS first before porting Go." },
  "spring-boot": { crates: "axum + tower (only for isolated high-memory services)", fit: "partial", note: "DI/AOP reflection ecosystems have high rewrite cost; isolate bounded services." },
  rails: { crates: "keep web/ActiveRecord in Ruby; extract hot paths only", fit: "none", note: "Rails conventions and ActiveRecord callbacks do not translate 1:1." },
  laravel: { crates: "keep web/Eloquent in PHP; extract hot paths only", fit: "none", note: "Migrate bounded services behind an HTTP front door rather than Eloquent models." },
});

export function detectLanguageForFile(relPath) {
  const lower = relPath.toLowerCase();
  if (lower.endsWith(".blade.php")) {
    return "ui";
  }
  const ext = path.extname(lower);
  if (UI_ONLY_EXTENSIONS.has(ext)) {
    return "ui";
  }
  return EXT_TO_LANG.get(ext) || null;
}

const GENERIC_TEST_PATH_RE = /(?:^|\/)(?:tests?|__tests__|fixtures?|testdata|specs?)\//i;

export function isTestFile(relPath, langId) {
  if (GENERIC_TEST_PATH_RE.test(relPath)) {
    return true;
  }
  const spec = LANGUAGE_SPECS[langId];
  if (!spec) {
    return false;
  }
  return spec.testPatterns.some((re) => re.test(relPath));
}

export function isUiFile(relPath, langId, content = "") {
  if (langId === "ui") {
    return true;
  }
  const spec = LANGUAGE_SPECS[langId];
  if (!spec) {
    return false;
  }
  if (spec.uiPatterns.some((re) => re.test(relPath))) {
    return true;
  }
  if (content && langId === "typescript") {
    if (/from\s+["'](?:react|react-dom|vue|svelte|next\/|@angular\/|solid-js)["']/.test(content)) {
      return true;
    }
    if (/\b(?:document\.querySelector|window\.addEventListener|HTMLElement|useState|useEffect)\b/.test(content)) {
      return true;
    }
  }
  if (content && langId === "python") {
    if (/\b(?:import\s+(?:tkinter|streamlit|gradio)|from\s+(?:PyQt|PySide|tkinter|streamlit|gradio))\b/.test(content)) {
      return true;
    }
  }
  return false;
}
