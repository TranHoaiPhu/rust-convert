import { SEVERITIES } from "../constants.js";
import { extractBalancedParens, stripCodeNoise } from "../utils/lexer.js";

/**
 * Polyglot detection rules for semantic parity traps, FFI boundary risks,
 * keep-in-host signals, and dynamic blockers.
 */
export const TRAP_RULES = Object.freeze([
  {
    id: "PY-JSON-ASCII",
    title: "Python json.dumps defaults to ensure_ascii=True (surrogate/ASCII escaping)",
    severity: SEVERITIES.HIGH,
    languages: ["python"],
    category: "byte-parity",
    customMatcher: "pyJsonAscii",
    impact:
      "Python escapes non-ASCII/emoji characters (e.g. \\ud83d\\udd25) by default while Rust serde_json emits raw UTF-8. Byte-sensitive caches, hashes, and downstream tokenizers diverge silently.",
    guidance:
      "Lock golden fixtures containing emoji/non-ASCII text. Either mirror ASCII escaping in Rust or confirm raw UTF-8 via an explicit ADR.",
  },
  {
    id: "PY-FLOOR-DIV",
    title: "Python floor division (//) or numeric modulo (%) differs from Rust truncation on negative operands",
    severity: SEVERITIES.HIGH,
    languages: ["python"],
    category: "numeric-parity",
    pattern: /(?:[^/:]\/\/[^=]|(?<!["'])\s%\s(?!["']))/,
    suppressIfLineMatches: /(?:"[^"]*"|'[^']*')\s*%/,
    impact:
      "Python floors toward negative infinity (-7 // 2 == -4, -7 % 2 == 1), whereas Rust truncates toward zero (-7 / 2 == -3, -7 % 2 == -1).",
    guidance:
      "Use explicit floor_div / py_mod helpers with negative-operand unit tests (rem_euclid agrees only for positive divisors).",
  },
  {
    id: "PY-BANKER-ROUND",
    title: "Python round() uses halves-to-even (banker's rounding)",
    severity: SEVERITIES.MEDIUM,
    languages: ["python"],
    category: "numeric-parity",
    pattern: /\bround\s*\(/,
    impact:
      "Python round(2.5) == 2 while Rust f64::round(2.5) == 3.0 (half away from zero).",
    guidance:
      "Use f64::round_ties_even() in Rust and add -2.5 / -0.5 / 0.5 / 2.5 boundary oracle cases.",
  },
  {
    id: "PY-BIGINT",
    title: "Unbounded integer exponentiation or wide shifts",
    severity: SEVERITIES.MEDIUM,
    languages: ["python"],
    category: "numeric-parity",
    pattern: /(?:[\w)\]]\s*\*\*\s*[\w(\d]|<<\s*(?:[3-9]\d|\d{3,})|\b\d{19,}\b)/,
    impact:
      "Python int never overflows; Rust i64/u64 panics in debug builds or wraps in release builds.",
    guidance:
      "Use checked arithmetic, i128, or num-bigint where inputs can exceed i64 bounds.",
  },
  {
    id: "ALREADY-COMPILED",
    title: "Already compiled native kernel (Numba / Cython / PyTorch / JAX / NumPy C-ops)",
    severity: SEVERITIES.HIGH,
    languages: ["python"],
    category: "keep-signal",
    pattern: /(?:(?:^|\s)@(?:njit|jit|vectorize)\b|\b(?:numba|cython|torch|tensorflow|jax)\b|\bnp\.(?:dot|matmul|einsum|fft|linalg|convolve)\b)/,
    impact:
      "Code already executes in compiled C/C++/CUDA/LLVM machine code; rewriting to Rust usually yields minimal gain and adds maintenance risk.",
    guidance:
      "Keep in host unless profiling proves Python wrapper overhead dominates; port only surrounding pure-Python hot loops.",
  },
  {
    id: "JS-UTF16-INDEX",
    title: "UTF-16 string indexing/length semantics (.slice, .charCodeAt, .substring, .indexOf)",
    severity: SEVERITIES.HIGH,
    languages: ["typescript"],
    category: "byte-parity",
    pattern: /\.(?:charCodeAt|codePointAt|substring|substr|slice|indexOf|lastIndexOf)\s*\(/,
    impact:
      "JS strings index by UTF-16 code units; Rust &str indexes by UTF-8 bytes and panics on non-char boundaries. Astral emoji shift offsets.",
    guidance:
      "Decide whether public offsets must preserve UTF-16 indices (use encode_utf16 / index mapping) and test astral emoji inputs.",
  },
  {
    id: "JS-LOOSE-COERCION",
    title: "Dynamic JS loose equality or implicit coercion (== / !=)",
    severity: SEVERITIES.MEDIUM,
    languages: ["typescript"],
    category: "type-parity",
    pattern: /[^=!<>]==[^=]|[^!]!=[^=]/,
    impact:
      "Loose equality coerces null/undefined/strings/numbers silently; typed Rust structs will reject or diverge on mixed inputs.",
    guidance:
      "Inspect callers for mixed-type inputs and record edge cases (null, undefined, empty string, '0', NaN).",
  },
  {
    id: "REGEX-BACKREF",
    title: "Regex lookaround or backreference unsupported by Rust regex crate",
    severity: SEVERITIES.HIGH,
    languages: ["python", "typescript", "go", "java", "kotlin", "csharp", "ruby", "php", "swift"],
    category: "dependency-parity",
    keepStrings: true,
    pattern: /\(\?(?:=|!|<=|<!)|\\[1-9]\b/,
    impact:
      "Rust's linear-time `regex` crate deliberately rejects lookarounds and backreferences, and differs on Unicode \\w/\\d/\\b defaults.",
    guidance:
      "Use `fancy-regex` or rewrite as an explicit parser; verify ASCII vs Unicode character classes against real text.",
  },
  {
    id: "DYNAMIC-CODE",
    title: "Dynamic code execution or runtime module evaluation",
    severity: SEVERITIES.CRITICAL,
    languages: ["python", "typescript", "ruby", "php", "java", "csharp", "powershell"],
    category: "blocker",
    customMatcher: "dynamicCode",
    impact:
      "Runtime code generation and arbitrary dynamic evaluation cannot be compiled statically into Rust without embedding an interpreter.",
    guidance:
      "Mark unit blocked or keep in host unless dynamic dispatch can be replaced with a closed Rust enum/trait registry.",
  },
  {
    id: "DYNAMIC-ATTR",
    title: "Runtime attribute mutation (setattr / delattr)",
    severity: SEVERITIES.MEDIUM,
    languages: ["python"],
    category: "type-parity",
    pattern: /\b(?:setattr|delattr)\s*\(/,
    impact:
      "Dynamic attribute assignment does not map directly to static Rust structs; map fields explicitly or use a map/enum.",
    guidance:
      "Inspect whether dynamic attributes represent a closed set of fields or arbitrary user keys.",
  },
  {
    id: "FFI-CHATTER-STREAM",
    title: "Per-item / per-token streaming loop (chatty FFI boundary constraint)",
    severity: SEVERITIES.HIGH,
    languages: ["python", "typescript", "ruby", "java", "go", "php", "csharp"],
    category: "ffi-economics",
    keepStrings: true,
    pattern: /(?:for\s+(?:(?:const|let|var)\s+)?(?:chunk|token|delta|event|packet|frame|msg|message)\s+(?:in|of)\b|\basync\s+for\b|\b(?:ReadableStream|TransformStream|EventSource|ServerSentEvent)\b|text\/event-stream|\bsse_(?:stream|parser|event|chunk)\b)/i,
    impact:
      "Crossing FFI per token, chunk, or event multiplies marshalling and GIL/V8 boundary overhead; batching tokens on live streams degrades time-to-first-token.",
    guidance:
      "Do not bridge only an inner parser across FFI. Either migrate the cohesive streaming hot path to Rust or keep it in the host language.",
  },
  {
    id: "ORDERED-MAP",
    title: "Key-order-sensitive serialization or ordered dictionary usage",
    severity: SEVERITIES.MEDIUM,
    languages: ["python", "typescript", "ruby", "php"],
    category: "byte-parity",
    pattern: /\b(?:OrderedDict|sort_keys\s*=\s*True|Object\.keys|JSON\.stringify)\b/,
    impact:
      "Rust HashMap randomizes iteration order; serialized payloads, hashes, and snapshots will drift unless order is preserved.",
    guidance:
      "Use `indexmap::IndexMap` (insertion order) or `BTreeMap` (sorted keys) wherever keys reach external output.",
  },
  {
    id: "GLOBAL-STATE",
    title: "Mutable module-level state or environment reads split across FFI boundary",
    severity: SEVERITIES.MEDIUM,
    languages: ["python", "typescript", "go", "java", "ruby", "php", "csharp"],
    category: "architecture",
    pattern: /(?:\b(?:global\s+\w+|os\.environ|process\.env|System\.getenv|os\.Getenv)\b|\bENV\s*\[)/,
    impact:
      "Split state between host runtime and Rust native module causes subtle drift when config or singletons mutate at runtime.",
    guidance:
      "Pass explicit config structs across the boundary or move state ownership completely to one side.",
  },
  {
    id: "TIME-RANDOM",
    title: "Wall-clock time or non-deterministic RNG inside logic",
    severity: SEVERITIES.LOW,
    languages: ["python", "typescript", "go", "java", "kotlin", "ruby", "php", "csharp", "swift"],
    category: "oracle-determinism",
    pattern: /(?:\b(?:datetime\.now|datetime\.utcnow|time\.time|Date\.now|Math\.random|random\.(?:random|randint|choice)|uuid4|crypto\.randomUUID|time\.Now)\b|\bnew\s+Date\s*\(\s*\))/,
    impact:
      "Unpinned clocks and RNGs break differential oracle replay unless injected or normalized.",
    guidance:
      "Inject Clock/Rng traits or pin deterministic seeds in differential oracle fixtures.",
  },
  {
    id: "ORM-CRUD-GLUE",
    title: "ORM / framework CRUD glue (low Rust ROI)",
    severity: SEVERITIES.MEDIUM,
    languages: ["python", "typescript", "ruby", "php", "java", "csharp"],
    category: "keep-signal",
    pattern: /(?:(?:^|\s)@Entity\b|\b(?:models\.Model|Base\.metadata|ActiveRecord::Base|Illuminate\\Database\\Eloquent|prisma\.\w+\.(?:findMany|create|update|delete)|DbContext)\b)/,
    impact:
      "I/O-bound ORM CRUD code spends most wall time waiting on the database; rewriting in Rust adds complexity with little latency benefit.",
    guidance:
      "Keep CRUD/ORM orchestration in the host language unless profiling shows serialization CPU saturation.",
  },
  {
    id: "RAW-POINTERS",
    title: "Raw pointers, manual allocation, or hardware/ABI-specific C/C++ constructs",
    severity: SEVERITIES.HIGH,
    languages: ["c"],
    category: "safety-parity",
    pattern: /\b(?:malloc|calloc|realloc|free|memcpy|memmove|volatile|__asm__|asm\s*\(|reinterpret_cast|offsetof)\b/,
    impact:
      "Aliasing, lifetime, and packed-struct ABI guarantees must be proved explicitly; naive unsafe translation defeats Rust's safety benefit.",
    guidance:
      "Define safe Rust ownership types internally and keep `extern \"C\"` unsafe shims strictly at the boundary with `// SAFETY:` proofs.",
  },
  {
    id: "FLOAT-MATH",
    title: "Transcendental floating-point math sensitive to FMA / libm rounding",
    severity: SEVERITIES.LOW,
    languages: ["python", "typescript", "go", "java", "c", "csharp", "ruby", "swift"],
    category: "numeric-parity",
    pattern: /\b(?:math|Math)\.(?:sin|cos|tan|exp|log|pow|atan2|hypot|erf)\s*\(/,
    impact:
      "libm implementations and fused multiply-add instructions differ by 1-2 ULPs across runtimes.",
    guidance:
      "Confirm whether exact bit equality or an explicit `--float-tolerance` is acceptable; record tolerance in an ADR.",
  },
]);

function lineNumberAt(text, index) {
  let line = 1;
  for (let i = 0; i < index; i += 1) {
    if (text[i] === "\n") {
      line += 1;
    }
  }
  return line;
}

function matchPyJsonAscii(codeNoComments, relPath) {
  const hits = [];
  const re = /\bjson\.dumps\s*\(/g;
  let m;
  while ((m = re.exec(codeNoComments)) !== null) {
    const openIdx = m.index + m[0].length - 1;
    const balanced = extractBalancedParens(codeNoComments, openIdx);
    const body = balanced ? balanced.args : codeNoComments.slice(openIdx, openIdx + 120);
    if (!/\bensure_ascii\s*=\s*False\b/.test(body)) {
      hits.push(`${relPath}:${lineNumberAt(codeNoComments, m.index)}`);
    }
  }
  return hits;
}

function matchDynamicCode(codeNoStrings, rawContent, langId, relPath) {
  const hasChildProcess =
    langId === "typescript" && /["'](?:node:)?child_process["']/.test(rawContent);
  const re =
    langId === "powershell"
      ? /\b(?:Invoke-Expression|iex)\b/gi
      : /(?:(?<![.\w])(?:eval|exec|__import__)\s*\(|\b(?:importlib\.import_module|monkeypatch|method_missing|define_method|instance_eval)\s*\(|new\s+Function\s*\()/g;

  const hits = [];
  let m;
  while ((m = re.exec(codeNoStrings)) !== null) {
    if (hasChildProcess && /^exec\s*\($/.test(m[0].trim())) {
      continue;
    }
    hits.push(`${relPath}:${lineNumberAt(codeNoStrings, m.index)}`);
  }
  return hits;
}

export function scanFileTraps(content, langId, relPath) {
  const findings = [];
  const codeNoComments = stripCodeNoise(content, langId, { stripStrings: false, stripRegexes: false });
  const codeNoRegexes = stripCodeNoise(content, langId, { stripStrings: false, stripRegexes: true });
  const codeNoStrings = stripCodeNoise(content, langId, { stripStrings: true, stripRegexes: true });
  const linesNoStrings = codeNoStrings.split(/\r?\n/);
  const linesNoComments = codeNoComments.split(/\r?\n/);
  const linesNoRegexes = codeNoRegexes.split(/\r?\n/);

  for (const rule of TRAP_RULES) {
    if (!rule.languages.includes(langId)) {
      continue;
    }

    if (rule.customMatcher === "pyJsonAscii") {
      const samples = matchPyJsonAscii(codeNoComments, relPath);
      if (samples.length > 0) {
        findings.push({
          id: rule.id,
          title: rule.title,
          severity: rule.severity,
          category: rule.category,
          count: samples.length,
          samples: samples.slice(0, 3),
          impact: rule.impact,
          guidance: rule.guidance,
        });
      }
      continue;
    }

    if (rule.customMatcher === "dynamicCode") {
      const samples = matchDynamicCode(codeNoStrings, content, langId, relPath);
      if (samples.length > 0) {
        findings.push({
          id: rule.id,
          title: rule.title,
          severity: rule.severity,
          category: rule.category,
          count: samples.length,
          samples: samples.slice(0, 3),
          impact: rule.impact,
          guidance: rule.guidance,
        });
      }
      continue;
    }

    const lines = rule.id === "REGEX-BACKREF"
      ? linesNoComments
      : rule.keepStrings
        ? linesNoRegexes
        : linesNoStrings;
    const samples = [];
    let count = 0;
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (!rule.pattern.test(line)) {
        continue;
      }
      if (rule.suppressIfLineMatches && rule.suppressIfLineMatches.test(line)) {
        continue;
      }
      count += 1;
      if (samples.length < 3) {
        samples.push(`${relPath}:${i + 1}`);
      }
    }

    if (count > 0) {
      findings.push({
        id: rule.id,
        title: rule.title,
        severity: rule.severity,
        category: rule.category,
        count,
        samples,
        impact: rule.impact,
        guidance: rule.guidance,
      });
    }
  }

  return findings;
}
