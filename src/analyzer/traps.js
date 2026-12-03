import { SEVERITIES } from "../constants.js";

/**
 * Polyglot semantic parity & FFI boundary trap catalog.
 * Each rule declares exact matching heuristics plus concrete engineering remediation.
 */
export const TRAP_RULES = Object.freeze([
  {
    id: "PY-JSON-ASCII",
    title: "Python json.dumps defaults to ensure_ascii=True (surrogate/ASCII escaping)",
    severity: SEVERITIES.HIGH,
    languages: ["python"],
    category: "byte-parity",
    pattern: /\bjson\.dumps\s*\(/,
    suppressIfLineMatches: /ensure_ascii\s*=\s*False/,
    impact:
      "Python escapes non-ASCII/emoji characters (e.g. \\ud83d\\udd25) by default while Rust serde_json emits raw UTF-8. Byte-sensitive caches, hashes, and downstream tokenizers diverge silently.",
    guidance:
      "Lock golden fixtures containing emoji/non-ASCII text. Either mirror ASCII escaping in Rust or confirm with the user that raw UTF-8 is accepted via ADR.",
  },
  {
    id: "PY-FLOOR-DIV",
    title: "Python floor division (//) or modulo (%) differs from Rust truncation on negative operands",
    severity: SEVERITIES.HIGH,
    languages: ["python"],
    category: "numeric-parity",
    pattern: /(?:[^/:]\/\/[^=]|\s%\s)/,
    suppressIfLineMatches: /^\s*#/,
    impact:
      "Python floors toward -infinity (-7 // 2 == -4, -7 % 2 == 1), whereas Rust truncates toward zero (-7 / 2 == -3, -7 % 2 == -1).",
    guidance:
      "Use div_euclid / rem_euclid (positive divisor only) or explicit floor_div / py_mod helpers with negative-operand unit tests.",
  },
  {
    id: "PY-BANKER-ROUND",
    title: "Python round() uses halves-to-even (banker's rounding)",
    severity: SEVERITIES.MEDIUM,
    languages: ["python"],
    category: "numeric-parity",
    pattern: /\bround\s*\(/,
    suppressIfLineMatches: /^\s*#/,
    impact:
      "Python round(2.5) == 2 while Rust f64::round(2.5) == 3.0 (half away from zero).",
    guidance:
      "Use f64::round_ties_even() in Rust and add 0.5 / 2.5 / -2.5 boundary oracle cases.",
  },
  {
    id: "PY-BIGINT",
    title: "Unbounded integer exponentiation or wide shifts",
    severity: SEVERITIES.MEDIUM,
    languages: ["python"],
    category: "numeric-parity",
    pattern: /(?:\*\*|<<\s*(?:[3-9]\d|\d{3,})|\b\d{19,}\b)/,
    suppressIfLineMatches: /^\s*#/,
    impact:
      "Python int never overflows; Rust i64/u64 panics in debug or wraps in release.",
    guidance:
      "Use checked arithmetic, i128, or num-bigint where inputs can exceed i64 bounds.",
  },
  {
    id: "ALREADY-COMPILED",
    title: "Already compiled native kernel (Numba / Cython / PyTorch / JAX / NumPy C-ops)",
    severity: SEVERITIES.HIGH,
    languages: ["python"],
    category: "keep-signal",
    pattern: /(?:@(?:njit|jit|vectorize)\b|\b(?:numba|cython|torch|tensorflow|jax)\b|\bnp\.(?:dot|matmul|einsum|fft|linalg|convolve)\b)/,
    suppressIfLineMatches: /^\s*#/,
    impact:
      "Code already executes in compiled C/C++/CUDA/LLVM machine code; rewriting to Rust usually yields minimal gain and adds maintenance risk.",
    guidance:
      "KEEP in host unless profiling proves Python wrapper overhead dominates; port only surrounding orchestration or pure-Python loops.",
  },
  {
    id: "JS-UTF16-INDEX",
    title: "UTF-16 string indexing/length semantics (.length, .slice, .charCodeAt, .substring)",
    severity: SEVERITIES.HIGH,
    languages: ["typescript"],
    category: "byte-parity",
    pattern: /\.(?:charCodeAt|codePointAt|substring|substr)\s*\(|\.(?:slice|indexOf|lastIndexOf)\s*\(/,
    suppressIfLineMatches: /^\s*\/\//,
    impact:
      "JS strings index by UTF-16 code units; Rust &str indexes by UTF-8 bytes and panics on non-char boundaries. Emoji and surrogate pairs shift offsets.",
    guidance:
      "Decide whether public offsets must preserve UTF-16 indices (use encode_utf16 / index mapping) and test astral emoji inputs.",
  },
  {
    id: "JS-LOOSE-COERCION",
    title: "Dynamic JS loose equality or implicit coercion (== / !=)",
    severity: SEVERITIES.MEDIUM,
    languages: ["typescript"],
    category: "type-parity",
    pattern: /[^=!]==[^=]|[^!]!=[^=]/,
    suppressIfLineMatches: /^\s*\/\//,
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
    pattern: /\(\?(?:=|!|<=|<!)|\\[1-9]\b/,
    suppressIfLineMatches: /^\s*(?:#|\/\/)/,
    impact:
      "Rust's linear-time `regex` crate deliberately rejects lookarounds and backreferences, and differs on Unicode \\w/\\d/\\b defaults.",
    guidance:
      "Use `fancy-regex` or rewrite as an explicit parser; verify ASCII vs Unicode character classes against real text.",
  },
  {
    id: "DYNAMIC-CODE",
    title: "Dynamic code execution, runtime import, or reflection/monkeypatching",
    severity: SEVERITIES.CRITICAL,
    languages: ["python", "typescript", "ruby", "php", "java", "csharp", "powershell"],
    category: "blocker",
    pattern: /(?:(?<![.\w])(?:eval|exec|__import__)\s*\(|\b(?:importlib\.import_module|monkeypatch|method_missing|define_method|instance_eval|Invoke-Expression)\s*\(|new\s+Function\s*\(|\b(?:setattr|delattr)\s*\()/,
    suppressIfLineMatches: /^\s*(?:#|\/\/)/,
    impact:
      "Runtime code generation and monkeypatching cannot be compiled statically into Rust without embedding an interpreter.",
    guidance:
      "Mark unit BLOCKED or KEEP_IN_HOST unless dynamic dispatch can be replaced with a closed Rust enum/trait registry.",
  },
  {
    id: "FFI-CHATTER-STREAM",
    title: "Per-item / per-token streaming loop risk (chatty FFI anti-pattern)",
    severity: SEVERITIES.HIGH,
    languages: ["python", "typescript", "ruby", "java", "go", "php", "csharp"],
    category: "ffi-economics",
    pattern: /(?:for\s+(?:(?:const|let|var)\s+)?(?:chunk|token|delta|event|packet|frame|msg|message)\s+(?:in|of)\b|\basync\s+for\b|\byield\s+|\b(?:ReadableStream|TransformStream|EventSource|ServerSentEvent)\b|text\/event-stream|\bsse_(?:stream|parser|event|chunk)\b)/i,
    suppressIfLineMatches: /^\s*(?:#|\/\/)/,
    impact:
      "Calling Rust across FFI per token/chunk/row multiplies marshalling and GIL/V8 boundary overhead (Anthropic's 3x-per-token FFI failure erased speedups).",
    guidance:
      "Do NOT bridge only the inner parser. Either migrate the full hot path (input -> logic -> stream) to Rust or batch items into coarse buffers.",
  },
  {
    id: "ORDERED-MAP",
    title: "Key-order-sensitive serialization or ordered dictionary usage",
    severity: SEVERITIES.MEDIUM,
    languages: ["python", "typescript", "ruby", "php"],
    category: "byte-parity",
    pattern: /\b(?:OrderedDict|sort_keys\s*=\s*True|Object\.keys|JSON\.stringify)\b/,
    suppressIfLineMatches: /^\s*(?:#|\/\/)/,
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
    pattern: /\b(?:global\s+\w+|os\.environ|process\.env|ENV\[|System\.getenv|os\.Getenv)\b/,
    suppressIfLineMatches: /^\s*(?:#|\/\/)/,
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
    pattern: /\b(?:datetime\.now|datetime\.utcnow|time\.time|Date\.now|new\s+Date\s*\(\s*\)|Math\.random|random\.(?:random|randint|choice)|uuid4|crypto\.randomUUID|time\.Now)\b/,
    suppressIfLineMatches: /^\s*(?:#|\/\/)/,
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
    pattern: /\b(?:models\.Model|Base\.metadata|@Entity\b|ActiveRecord::Base|Illuminate\\Database\\Eloquent|prisma\.\w+\.(?:findMany|create|update|delete)|DbContext)\b/,
    suppressIfLineMatches: /^\s*(?:#|\/\/)/,
    impact:
      "I/O-bound ORM CRUD code spends >95% of wall time waiting on the database; rewriting in Rust adds complexity with negligible latency benefit.",
    guidance:
      "KEEP in host language unless profiling shows serialization/query-building CPU saturation.",
  },
  {
    id: "RAW-POINTERS",
    title: "Raw pointers, manual allocation, or hardware/ABI-specific C/C++ constructs",
    severity: SEVERITIES.HIGH,
    languages: ["c"],
    category: "safety-parity",
    pattern: /\b(?:malloc|calloc|realloc|free|memcpy|memmove|volatile|__asm__|asm\s*\(|reinterpret_cast|offsetof)\b/,
    suppressIfLineMatches: /^\s*\/\//,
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
    suppressIfLineMatches: /^\s*(?:#|\/\/)/,
    impact:
      "libm implementations and fused multiply-add instructions differ by 1-2 ULPs across runtimes.",
    guidance:
      "Confirm whether exact bit equality or an explicit `--float-tolerance` is acceptable; record tolerance in an ADR.",
  },
]);

export function scanFileTraps(content, langId, relPath) {
  const findings = [];
  const lines = content.split(/\r?\n/);
  const seenPerRule = new Map();

  for (const rule of TRAP_RULES) {
    if (!rule.languages.includes(langId)) {
      continue;
    }
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (!rule.pattern.test(line)) {
        continue;
      }
      if (rule.suppressIfLineMatches && rule.suppressIfLineMatches.test(line)) {
        continue;
      }
      let bucket = seenPerRule.get(rule.id);
      if (!bucket) {
        bucket = {
          id: rule.id,
          title: rule.title,
          severity: rule.severity,
          category: rule.category,
          count: 0,
          samples: [],
          impact: rule.impact,
          guidance: rule.guidance,
        };
        seenPerRule.set(rule.id, bucket);
        findings.push(bucket);
      }
      bucket.count += 1;
      if (bucket.samples.length < 3) {
        bucket.samples.push(`${relPath}:${i + 1}`);
      }
    }
  }
  return findings;
}
