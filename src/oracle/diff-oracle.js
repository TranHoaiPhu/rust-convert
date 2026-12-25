/**
 * Byte-level CLI and HTTP differential oracle with exact JSON tokenization,
 * int64/float lexeme preservation, and salted-hash `--redact` output.
 *
 * @module
 */
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const UTF8_FATAL_DECODER = new TextDecoder("utf-8", { fatal: true });
const DEFAULT_COMPARE_HEADERS = ["content-type", "location", "cache-control"];
const INTEGER_LEXEME_RE = /^-?(?:0|[1-9]\d*)$/;
const ANSI_RE = /\x1B\[[0-?]*[ -/]*[@-~]/g;

function createHashFn(redact) {
  const salt = redact ? crypto.randomBytes(16).toString("hex") : "";
  return (bufOrStr) => {
    const h = crypto.createHash("sha256");
    if (salt) {
      h.update(salt);
      h.update(":");
    }
    h.update(bufOrStr);
    return h.digest("hex").slice(0, 16);
  };
}

/**
 * Split a command string into executable + argv while respecting single and double quotes.
 * Preserves Windows path backslashes inside double quotes; only `\"` unescapes to `"`.
 */
export function splitCommand(commandLine) {
  const tokens = [];
  let current = "";
  let quote = null;
  for (let i = 0; i < commandLine.length; i += 1) {
    const ch = commandLine[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else if (ch === "\\" && quote === '"' && i + 1 < commandLine.length && commandLine[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = "";
      }
    } else {
      current += ch;
    }
  }
  if (current.length > 0) {
    tokens.push(current);
  }
  return tokens;
}

function decodeUtf8Strict(buf) {
  try {
    return UTF8_FATAL_DECODER.decode(buf);
  } catch {
    return null;
  }
}

function firstDiffByteOffset(a, b) {
  const minLen = Math.min(a.length, b.length);
  for (let i = 0; i < minLen; i += 1) {
    if (a[i] !== b[i]) {
      return i;
    }
  }
  return a.length === b.length ? -1 : minLen;
}

/**
 * RFC 8259 JSON tokenizer preserving exact raw lexemes for numbers and strings.
 */
function tokenizeJson(text) {
  const tokens = [];
  let i = 0;
  const n = text.length;

  while (i < n) {
    const ch = text[i];
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
      i += 1;
      continue;
    }
    if ("{}[]:,".includes(ch)) {
      tokens.push({ type: "punct", raw: ch });
      i += 1;
      continue;
    }
    if (ch === '"') {
      let j = i + 1;
      while (j < n) {
        if (text[j] === "\\") {
          j += 2;
          continue;
        }
        if (text[j] === '"') {
          j += 1;
          break;
        }
        j += 1;
      }
      if (j > n || text[j - 1] !== '"') {
        return null;
      }
      const raw = text.slice(i, j);
      let decoded;
      try {
        decoded = JSON.parse(raw);
      } catch {
        return null;
      }
      tokens.push({ type: "string", raw, value: decoded });
      i = j;
      continue;
    }
    if (ch === "-" || (ch >= "0" && ch <= "9")) {
      const m = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(text.slice(i));
      if (!m) {
        return null;
      }
      tokens.push({ type: "number", raw: m[0] });
      i += m[0].length;
      continue;
    }
    if (text.startsWith("true", i)) {
      tokens.push({ type: "bool", raw: "true", value: true });
      i += 4;
      continue;
    }
    if (text.startsWith("false", i)) {
      tokens.push({ type: "bool", raw: "false", value: false });
      i += 5;
      continue;
    }
    if (text.startsWith("null", i)) {
      tokens.push({ type: "null", raw: "null", value: null });
      i += 4;
      continue;
    }
    return null;
  }

  return tokens;
}

function parseJsonAst(tokens) {
  let pos = 0;

  function parseValue() {
    if (pos >= tokens.length) {
      return null;
    }
    const tok = tokens[pos];
    if (tok.type === "string" || tok.type === "number" || tok.type === "bool" || tok.type === "null") {
      pos += 1;
      return tok;
    }
    if (tok.type === "punct" && tok.raw === "[") {
      pos += 1;
      const items = [];
      if (pos < tokens.length && tokens[pos].type === "punct" && tokens[pos].raw === "]") {
        pos += 1;
        return { type: "array", items };
      }
      while (pos < tokens.length) {
        const val = parseValue();
        if (!val) return null;
        items.push(val);
        if (pos >= tokens.length) return null;
        if (tokens[pos].type === "punct" && tokens[pos].raw === ",") {
          pos += 1;
          continue;
        }
        if (tokens[pos].type === "punct" && tokens[pos].raw === "]") {
          pos += 1;
          return { type: "array", items };
        }
        return null;
      }
      return null;
    }
    if (tok.type === "punct" && tok.raw === "{") {
      pos += 1;
      const entries = [];
      if (pos < tokens.length && tokens[pos].type === "punct" && tokens[pos].raw === "}") {
        pos += 1;
        return { type: "object", entries };
      }
      while (pos < tokens.length) {
        const keyTok = tokens[pos];
        if (!keyTok || keyTok.type !== "string") return null;
        pos += 1;
        if (pos >= tokens.length || tokens[pos].type !== "punct" || tokens[pos].raw !== ":") return null;
        pos += 1;
        const val = parseValue();
        if (!val) return null;
        entries.push({ key: keyTok.value, keyRaw: keyTok.raw, value: val });
        if (pos >= tokens.length) return null;
        if (tokens[pos].type === "punct" && tokens[pos].raw === ",") {
          pos += 1;
          continue;
        }
        if (tokens[pos].type === "punct" && tokens[pos].raw === "}") {
          pos += 1;
          return { type: "object", entries };
        }
        return null;
      }
      return null;
    }
    return null;
  }

  const root = parseValue();
  if (!root || pos !== tokens.length) {
    return null;
  }
  return root;
}

function compareNumberNodes(a, b, floatTolerance) {
  if (a.raw === b.raw) {
    return { equal: true, formatDiff: false, usedTolerance: false };
  }
  const aInt = INTEGER_LEXEME_RE.test(a.raw);
  const bInt = INTEGER_LEXEME_RE.test(b.raw);
  if (aInt && bInt) {
    // Exact arbitrary-precision integer comparison avoids IEEE-754 >2^53 collision.
    if (BigInt(a.raw) === BigInt(b.raw)) {
      return { equal: true, formatDiff: true, usedTolerance: false };
    }
    return { equal: false, formatDiff: false, usedTolerance: false };
  }
  const numA = Number(a.raw);
  const numB = Number(b.raw);
  if (numA === numB) {
    // Reject mixed int/float beyond safe integer precision (e.g. 9007199254740993 vs 9007199254740992.0).
    if ((aInt && !Number.isSafeInteger(numA)) || (bInt && !Number.isSafeInteger(numB))) {
      return { equal: false, formatDiff: false, usedTolerance: false };
    }
    return { equal: true, formatDiff: true, usedTolerance: false };
  }
  if (floatTolerance > 0 && Number.isFinite(numA) && Number.isFinite(numB)) {
    const scale = Math.max(1, Math.abs(numA), Math.abs(numB));
    if (Math.abs(numA - numB) <= floatTolerance * scale) {
      return { equal: true, formatDiff: false, usedTolerance: true };
    }
  }
  return { equal: false, formatDiff: false, usedTolerance: false };
}

function compareJsonAst(a, b, opts, currentPath = "$") {
  if (a.type !== b.type) {
    return { equal: false, path: currentPath, kind: `${a.type}->${b.type}` };
  }
  if (a.type === "null" || a.type === "bool") {
    return a.value === b.value
      ? { equal: true, formatDiff: false, asciiDiff: false, keyOrderDiff: false, usedTolerance: false }
      : { equal: false, path: currentPath, kind: a.type };
  }
  if (a.type === "string") {
    if (a.value !== b.value) {
      return { equal: false, path: currentPath, kind: "string" };
    }
    const asciiDiff =
      a.raw !== b.raw &&
      ((/\\u[0-9a-fA-F]{4}/.test(a.raw) && !/\\u[0-9a-fA-F]{4}/.test(b.raw)) ||
        (!/\\u[0-9a-fA-F]{4}/.test(a.raw) && /\\u[0-9a-fA-F]{4}/.test(b.raw)));
    return { equal: true, formatDiff: false, asciiDiff, keyOrderDiff: false, usedTolerance: false };
  }
  if (a.type === "number") {
    const r = compareNumberNodes(a, b, opts.floatTolerance);
    if (!r.equal) {
      return { equal: false, path: currentPath, kind: "number" };
    }
    return { equal: true, formatDiff: r.formatDiff, asciiDiff: false, keyOrderDiff: false, usedTolerance: r.usedTolerance };
  }
  if (a.type === "array") {
    if (a.items.length !== b.items.length) {
      return { equal: false, path: currentPath, kind: `array-len:${a.items.length}->${b.items.length}` };
    }
    let formatDiff = false;
    let asciiDiff = false;
    let keyOrderDiff = false;
    let usedTolerance = false;
    for (let i = 0; i < a.items.length; i += 1) {
      const r = compareJsonAst(a.items[i], b.items[i], opts, `${currentPath}[${i}]`);
      if (!r.equal) return r;
      formatDiff = formatDiff || r.formatDiff;
      asciiDiff = asciiDiff || r.asciiDiff;
      keyOrderDiff = keyOrderDiff || r.keyOrderDiff;
      usedTolerance = usedTolerance || r.usedTolerance;
    }
    return { equal: true, formatDiff, asciiDiff, keyOrderDiff, usedTolerance };
  }
  if (a.type === "object") {
    const mapA = new Map();
    const mapB = new Map();
    const orderA = [];
    const orderB = [];
    for (const e of a.entries) {
      if (!mapA.has(e.key)) orderA.push(e.key);
      mapA.set(e.key, e);
    }
    for (const e of b.entries) {
      if (!mapB.has(e.key)) orderB.push(e.key);
      mapB.set(e.key, e);
    }

    for (let i = 0; i < orderA.length; i += 1) {
      const k = orderA[i];
      if (!mapB.has(k)) {
        const seg = opts.redact ? `#k${i}` : k;
        return { equal: false, path: `${currentPath}.${seg}`, kind: "missing-key" };
      }
    }
    for (let i = 0; i < orderB.length; i += 1) {
      const k = orderB[i];
      if (!mapA.has(k)) {
        const seg = opts.redact ? `#k${i}` : k;
        return { equal: false, path: `${currentPath}.${seg}`, kind: "extra-key" };
      }
    }

    let formatDiff = false;
    let asciiDiff = false;
    let keyOrderDiff = orderA.some((k, idx) => orderB[idx] !== k);
    let usedTolerance = false;

    for (let i = 0; i < orderA.length; i += 1) {
      const k = orderA[i];
      const ea = mapA.get(k);
      const eb = mapB.get(k);
      if (ea.keyRaw !== eb.keyRaw) {
        const keyAscii =
          (/\\u[0-9a-fA-F]{4}/.test(ea.keyRaw) && !/\\u[0-9a-fA-F]{4}/.test(eb.keyRaw)) ||
          (!/\\u[0-9a-fA-F]{4}/.test(ea.keyRaw) && /\\u[0-9a-fA-F]{4}/.test(eb.keyRaw));
        asciiDiff = asciiDiff || keyAscii;
      }
      const seg = opts.redact ? `#k${i}` : k;
      const r = compareJsonAst(ea.value, eb.value, opts, `${currentPath}.${seg}`);
      if (!r.equal) return r;
      formatDiff = formatDiff || r.formatDiff;
      asciiDiff = asciiDiff || r.asciiDiff;
      keyOrderDiff = keyOrderDiff || r.keyOrderDiff;
      usedTolerance = usedTolerance || r.usedTolerance;
    }

    return { equal: true, formatDiff, asciiDiff, keyOrderDiff, usedTolerance };
  }
  return { equal: false, path: currentPath, kind: "unknown" };
}

function applyScrub(text, scrubRegexes) {
  let out = text;
  for (const re of scrubRegexes) {
    out = out.replace(re, "<SCRUBBED>");
  }
  return out;
}

/**
 * Compare baseline and candidate byte buffers with strict UTF-8 validation and
 * exact token-level JSON semantic trap classification.
 */
export function classifyByteDiff(baseBuf, candBuf, options = {}) {
  const {
    floatTolerance = 0,
    ignoreKeyOrder = false,
    ignoreJsonWhitespace = false,
    redact = false,
    scrubPatterns = [],
    hashFn = createHashFn(redact),
  } = options;

  let effectiveBase = baseBuf;
  let effectiveCand = candBuf;
  const scrubRegexes = scrubPatterns.map((p) => (p instanceof RegExp ? p : new RegExp(p, "g")));

  const baseDecoded = decodeUtf8Strict(baseBuf);
  const candDecoded = decodeUtf8Strict(candBuf);

  if (scrubRegexes.length > 0 && baseDecoded !== null && candDecoded !== null) {
    effectiveBase = Buffer.from(applyScrub(baseDecoded, scrubRegexes), "utf8");
    effectiveCand = Buffer.from(applyScrub(candDecoded, scrubRegexes), "utf8");
  }

  const firstDiffByte = firstDiffByteOffset(effectiveBase, effectiveCand);
  const fingerprint = {
    baselineLen: effectiveBase.length,
    candidateLen: effectiveCand.length,
    baselineSha256: hashFn(effectiveBase),
    candidateSha256: hashFn(effectiveCand),
    firstDiffByte,
  };

  if (firstDiffByte === -1) {
    return { matched: true, diffClass: "EXACT_MATCH", ...fingerprint };
  }

  // Non-UTF-8 binary payloads must never be coerced into text or mislabeled as CRLF.
  const baseText = decodeUtf8Strict(effectiveBase);
  const candText = decodeUtf8Strict(effectiveCand);
  if (baseText === null || candText === null) {
    return {
      matched: false,
      diffClass: "BINARY_BYTE_MISMATCH",
      hint: `Binary byte divergence at offset ${firstDiffByte} (baseline ${effectiveBase.length}B vs candidate ${effectiveCand.length}B).`,
      ...fingerprint,
    };
  }

  if (baseText.replace(/\r\n/g, "\n") === candText.replace(/\r\n/g, "\n")) {
    return {
      matched: false,
      diffClass: "LINE_ENDING_MISMATCH",
      hint: "Outputs match after normalizing CRLF/LF line endings.",
      ...fingerprint,
    };
  }

  // Token-level JSON analysis: preserves exact int64 & numeric lexemes.
  const baseTokens = tokenizeJson(baseText);
  const candTokens = tokenizeJson(candText);
  if (baseTokens && candTokens) {
    const baseAst = parseJsonAst(baseTokens);
    const candAst = parseJsonAst(candTokens);
    if (baseAst && candAst) {
      // Exact token sequence match => strictly whitespace outside tokens differed.
      const tokensIdentical =
        baseTokens.length === candTokens.length &&
        baseTokens.every((tok, idx) => tok.type === candTokens[idx].type && tok.raw === candTokens[idx].raw);

      if (tokensIdentical) {
        return {
          matched: Boolean(ignoreJsonWhitespace),
          diffClass: "JSON_WHITESPACE_MISMATCH",
          hint: "JSON tokens are byte-identical; only separator whitespace differs.",
          ...fingerprint,
        };
      }

      const cmp = compareJsonAst(baseAst, candAst, { floatTolerance, redact });
      if (!cmp.equal) {
        return {
          matched: false,
          diffClass: "JSON_VALUE_MISMATCH",
          jsonPath: cmp.path,
          jsonKind: cmp.kind,
          hint: `JSON diverged at ${cmp.path} (${cmp.kind}).`,
          ...fingerprint,
        };
      }

      if (cmp.asciiDiff) {
        return {
          matched: false,
          diffClass: "JSON_ASCII_ESCAPE_MISMATCH",
          hint: "Parsed JSON is identical, but one side escapes non-ASCII/emoji as \\uXXXX while the other emits raw UTF-8.",
          ...fingerprint,
        };
      }

      if (cmp.formatDiff) {
        // Numeric lexeme differences (e.g. 1.0 vs 1) are NEVER excused by --ignore-json-whitespace.
        return {
          matched: false,
          diffClass: "JSON_NUMERIC_FORMAT_MISMATCH",
          hint: "Parsed numeric values are equal, but raw wire lexemes differ (e.g. 1 vs 1.0 or exponent form).",
          ...fingerprint,
        };
      }

      if (cmp.keyOrderDiff) {
        return {
          matched: Boolean(ignoreKeyOrder),
          diffClass: "JSON_KEY_ORDER_MISMATCH",
          hint: "Parsed JSON values match, but object key order differs (use IndexMap or BTreeMap in Rust).",
          ...fingerprint,
        };
      }

      if (cmp.usedTolerance) {
        return {
          matched: true,
          diffClass: "NUMERIC_FLOAT_TOLERANCE_MATCH",
          hint: `Matched within --float-tolerance ${floatTolerance}.`,
          ...fingerprint,
        };
      }
    }
  }

  return {
    matched: false,
    diffClass: "RAW_BYTE_MISMATCH",
    hint: `First byte divergence at offset ${firstDiffByte} (baseline ${effectiveBase.length}B vs candidate ${effectiveCand.length}B).`,
    ...fingerprint,
  };
}

/**
 * Load JSONL oracle cases without ever echoing raw payload text in parse error messages.
 */
export function loadCasesJsonl(casesPath) {
  const full = path.resolve(casesPath);
  if (!fs.existsSync(full)) {
    throw new Error(`Oracle cases file not found: ${full}`);
  }
  const lines = fs
    .readFileSync(full, "utf8")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));

  return lines.map((line, index) => {
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      // Never include V8's SyntaxError excerpt, which can contain sensitive payload prefixes.
      throw new Error(`Invalid JSON syntax on line ${index + 1} of ${path.basename(full)}.`);
    }
    return {
      id: parsed.id || `case-${String(index + 1).padStart(4, "0")}`,
      args: Array.isArray(parsed.args) ? parsed.args.map(String) : [],
      stdin: typeof parsed.stdin === "string" ? parsed.stdin : "",
      env: parsed.env && typeof parsed.env === "object" ? parsed.env : {},
      method: parsed.method || "GET",
      path: parsed.path || "/",
      headers: parsed.headers && typeof parsed.headers === "object" ? parsed.headers : {},
      body: parsed.body !== undefined ? (typeof parsed.body === "string" ? parsed.body : JSON.stringify(parsed.body)) : undefined,
    };
  });
}

/**
 * Detect Windows .cmd/.bat shims (such as npm/npx/pnpm) without enabling shell:true.
 */
function findWindowsCmdShim(cmdName) {
  if (process.platform !== "win32" || path.isAbsolute(cmdName) || cmdName.includes("\\") || cmdName.includes("/")) {
    if (process.platform === "win32" && /\.(?:cmd|bat)$/i.test(cmdName)) {
      return cmdName;
    }
    return null;
  }
  const pathEnv = process.env.PATH || process.env.Path || "";
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of [".exe", ".com"]) {
      if (fs.existsSync(path.join(dir, `${cmdName}${ext}`))) {
        return null;
      }
    }
    for (const ext of [".cmd", ".bat"]) {
      const candidate = path.join(dir, `${cmdName}${ext}`);
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
  }
  return null;
}

function classifySpawnError(cmd, err) {
  if (err.code === "ETIMEDOUT") {
    return { errorClass: "TIMEOUT", message: `Command "${cmd}" timed out.` };
  }
  if (err.code === "ENOBUFS") {
    return { errorClass: "BUFFER_OVERFLOW", message: `Command "${cmd}" exceeded stdout/stderr buffer limit.` };
  }
  if (err.code === "ENOENT") {
    const shim = findWindowsCmdShim(cmd);
    if (shim) {
      return {
        errorClass: "WINDOWS_CMD_SHIM",
        message: `"${cmd}" resolves to a Windows batch shim (${path.basename(shim)}), which cannot run without a shell. Invoke the underlying runtime directly (e.g. node <script> or python <script>).`,
      };
    }
  }
  return { errorClass: "SPAWN_ERROR", message: `Failed to execute "${cmd}" (${err.code || err.message}).` };
}

function executeProcessSync(tokens, caseItem, options) {
  const [cmd, ...baseArgs] = tokens;
  const started = performance.now();
  const proc = spawnSync(cmd, [...baseArgs, ...caseItem.args], {
    cwd: options.cwd || process.cwd(),
    input: caseItem.stdin,
    env: { ...process.env, ...caseItem.env },
    timeout: options.timeoutMs || 15000,
    maxBuffer: options.maxBuffer || 16 * 1024 * 1024,
    windowsHide: true,
  });
  const elapsedMs = Number((performance.now() - started).toFixed(2));
  if (proc.error) {
    return {
      ...classifySpawnError(cmd, proc.error),
      exitCode: null,
      signal: proc.signal || null,
      stdout: Buffer.alloc(0),
      stderr: Buffer.alloc(0),
      elapsedMs,
    };
  }
  return {
    errorClass: null,
    message: null,
    exitCode: proc.status,
    signal: proc.signal || null,
    stdout: Buffer.isBuffer(proc.stdout) ? proc.stdout : Buffer.from(proc.stdout || ""),
    stderr: Buffer.isBuffer(proc.stderr) ? proc.stderr : Buffer.from(proc.stderr || ""),
    elapsedMs,
  };
}

function executeProcessAsync(tokens, caseItem, options) {
  const [cmd, ...baseArgs] = tokens;
  const timeoutMs = options.timeoutMs || 15000;
  const maxBuffer = options.maxBuffer || 16 * 1024 * 1024;
  const started = performance.now();

  return new Promise((resolve) => {
    let settled = false;
    let timer = null;
    let onAbort = null;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) {
        clearTimeout(timer);
      }
      if (options.signal && onAbort) {
        options.signal.removeEventListener("abort", onAbort);
      }
      resolve(result);
    };

    const shim = findWindowsCmdShim(cmd);
    if (shim) {
      finish({
        errorClass: "WINDOWS_CMD_SHIM",
        message: `"${cmd}" resolves to a Windows batch shim (${path.basename(shim)}). Invoke the underlying binary directly (e.g. node <script>).`,
        exitCode: null,
        signal: null,
        stdout: Buffer.alloc(0),
        stderr: Buffer.alloc(0),
        elapsedMs: 0,
      });
      return;
    }

    let child;
    try {
      child = spawn(cmd, [...baseArgs, ...caseItem.args], {
        cwd: options.cwd || process.cwd(),
        env: { ...process.env, ...caseItem.env },
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch (err) {
      finish({
        ...classifySpawnError(cmd, err),
        exitCode: null,
        signal: null,
        stdout: Buffer.alloc(0),
        stderr: Buffer.alloc(0),
        elapsedMs: Number((performance.now() - started).toFixed(2)),
      });
      return;
    }

    const stdoutChunks = [];
    const stderrChunks = [];
    let outBytes = 0;
    let errBytes = 0;

    onAbort = () => {
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
      finish({
        errorClass: "ABORTED",
        message: `Command "${cmd}" aborted by caller signal.`,
        exitCode: null,
        signal: "SIGKILL",
        stdout: Buffer.alloc(0),
        stderr: Buffer.alloc(0),
        elapsedMs: Number((performance.now() - started).toFixed(2)),
      });
    };

    if (options.signal) {
      if (options.signal.aborted) {
        onAbort();
        return;
      }
      options.signal.addEventListener("abort", onAbort, { once: true });
    }

    timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
      finish({
        errorClass: "TIMEOUT",
        message: `Command "${cmd}" timed out after ${timeoutMs}ms.`,
        exitCode: null,
        signal: "SIGKILL",
        stdout: Buffer.alloc(0),
        stderr: Buffer.alloc(0),
        elapsedMs: Number((performance.now() - started).toFixed(2)),
      });
    }, timeoutMs);

    child.stdout.on("data", (chunk) => {
      outBytes += chunk.length;
      if (outBytes > maxBuffer) {
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
        finish({
          errorClass: "BUFFER_OVERFLOW",
          message: `Command "${cmd}" exceeded stdout buffer limit.`,
          exitCode: null,
          signal: null,
          stdout: Buffer.alloc(0),
          stderr: Buffer.alloc(0),
          elapsedMs: Number((performance.now() - started).toFixed(2)),
        });
        return;
      }
      stdoutChunks.push(chunk);
    });

    child.stderr.on("data", (chunk) => {
      errBytes += chunk.length;
      if (errBytes > maxBuffer) {
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
        finish({
          errorClass: "BUFFER_OVERFLOW",
          message: `Command "${cmd}" exceeded stderr buffer limit.`,
          exitCode: null,
          signal: null,
          stdout: Buffer.alloc(0),
          stderr: Buffer.alloc(0),
          elapsedMs: Number((performance.now() - started).toFixed(2)),
        });
        return;
      }
      stderrChunks.push(chunk);
    });

    child.on("error", (err) => {
      finish({
        ...classifySpawnError(cmd, err),
        exitCode: null,
        signal: null,
        stdout: Buffer.alloc(0),
        stderr: Buffer.alloc(0),
        elapsedMs: Number((performance.now() - started).toFixed(2)),
      });
    });

    child.on("close", (code, sig) => {
      finish({
        errorClass: null,
        message: null,
        exitCode: code,
        signal: sig || null,
        stdout: Buffer.concat(stdoutChunks),
        stderr: Buffer.concat(stderrChunks),
        elapsedMs: Number((performance.now() - started).toFixed(2)),
      });
    });

    if (caseItem.stdin) {
      child.stdin.write(caseItem.stdin);
    }
    child.stdin.end();
  });
}

function normalizeStderrBuf(buf) {
  const txt = decodeUtf8Strict(buf);
  if (txt === null) return buf;
  return Buffer.from(txt.replace(ANSI_RE, "").replace(/\r\n/g, "\n").trim(), "utf8");
}

function median(values) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? Number(sorted[mid].toFixed(2))
    : Number(((sorted[mid - 1] + sorted[mid]) / 2).toFixed(2));
}

function summarizeClusters(mismatches) {
  const groups = new Map();
  for (const m of mismatches) {
    const key = [m.channel, m.diffClass, m.jsonPath || `byte:${m.firstDiffByte}`].join("|");
    const bucket = groups.get(key) || {
      channel: m.channel,
      diffClass: m.diffClass,
      location: m.jsonPath || (m.firstDiffByte >= 0 ? `byte ${m.firstDiffByte}` : "status"),
      count: 0,
      sampleCases: [],
      hint: m.hint || "",
    };
    bucket.count += 1;
    if (bucket.sampleCases.length < 5) {
      bucket.sampleCases.push(m.caseId);
    }
    groups.set(key, bucket);
  }
  return [...groups.values()].sort((a, b) => b.count - a.count || a.diffClass.localeCompare(b.diffClass));
}

function compareCliExecutionPair(caseId, baseRes, candRes, opts) {
  const problems = [];

  if (baseRes.errorClass || candRes.errorClass) {
    if (baseRes.errorClass) {
      problems.push({
        caseId,
        channel: "baseline_exec",
        diffClass: baseRes.errorClass,
        firstDiffByte: -1,
        hint: baseRes.message,
      });
    }
    if (candRes.errorClass) {
      problems.push({
        caseId,
        channel: "candidate_exec",
        diffClass: candRes.errorClass,
        firstDiffByte: -1,
        hint: candRes.message,
      });
    }
    return problems;
  }

  if (baseRes.signal !== candRes.signal) {
    problems.push({
      caseId,
      channel: "signal",
      diffClass: "SIGNAL_MISMATCH",
      firstDiffByte: -1,
      baselineSignal: baseRes.signal,
      candidateSignal: candRes.signal,
      hint: `Process termination signal diverged (${baseRes.signal || "none"} -> ${candRes.signal || "none"}).`,
    });
  } else if (baseRes.exitCode !== candRes.exitCode) {
    problems.push({
      caseId,
      channel: "exit_code",
      diffClass: "EXIT_CODE_MISMATCH",
      firstDiffByte: -1,
      baselineExit: baseRes.exitCode,
      candidateExit: candRes.exitCode,
      hint: `Exit code diverged (${baseRes.exitCode} -> ${candRes.exitCode}).`,
    });
  }

  const stdoutDiff = classifyByteDiff(baseRes.stdout, candRes.stdout, opts);
  if (!stdoutDiff.matched) {
    const entry = { caseId, channel: "stdout", ...stdoutDiff };
    if (!opts.redact) {
      entry.baselinePreview = baseRes.stdout.toString("utf8").slice(0, 160);
      entry.candidatePreview = candRes.stdout.toString("utf8").slice(0, 160);
    }
    problems.push(entry);
  }

  if (opts.stderrMode !== "ignore") {
    const baseErr = opts.stderrMode === "normalized" ? normalizeStderrBuf(baseRes.stderr) : baseRes.stderr;
    const candErr = opts.stderrMode === "normalized" ? normalizeStderrBuf(candRes.stderr) : candRes.stderr;
    const stderrDiff = classifyByteDiff(baseErr, candErr, opts);
    if (!stderrDiff.matched) {
      const entry = { caseId, channel: "stderr", ...stderrDiff };
      if (!opts.redact) {
        entry.baselinePreview = baseRes.stderr.toString("utf8").slice(0, 160);
        entry.candidatePreview = candRes.stderr.toString("utf8").slice(0, 160);
      }
      problems.push(entry);
    }
  }

  return problems;
}

function buildOracleSummary(mode, redact, total, matched, baseTimes, candTimes, mismatches) {
  const baselineTotalMs = Number(baseTimes.reduce((a, b) => a + b, 0).toFixed(2));
  const candidateTotalMs = Number(candTimes.reduce((a, b) => a + b, 0).toFixed(2));
  const baselineMedianMs = median(baseTimes);
  const candidateMedianMs = median(candTimes);
  const parityPct = total > 0 ? Number(((matched / total) * 100).toFixed(2)) : 100;
  const speedupRatio = candidateMedianMs > 0 ? Number((baselineMedianMs / candidateMedianMs).toFixed(2)) : null;

  return {
    schema: "rust-convert/oracle@2",
    mode,
    redacted: Boolean(redact),
    ok: matched === total,
    totalCases: total,
    matchedCases: matched,
    failedCases: total - matched,
    parityPct,
    timing: {
      baselineTotalMs,
      candidateTotalMs,
      baselineMedianMs,
      candidateMedianMs,
      speedupRatio,
    },
    distinctDifferences: summarizeClusters(mismatches),
    mismatches,
  };
}

/**
 * Run deterministic differential oracle between baseline and candidate CLI commands (synchronous).
 */
export function runCliOracle(options) {
  const {
    baselineCmd,
    candidateCmd,
    cases,
    redact = false,
    floatTolerance = 0,
    ignoreKeyOrder = false,
    ignoreJsonWhitespace = false,
    stderrMode = "exact",
    scrubPatterns = [],
    repeat = 1,
    timeoutMs = 15000,
    cwd = process.cwd(),
  } = options;

  const baseTokens = splitCommand(baselineCmd || "");
  const candTokens = splitCommand(candidateCmd || "");
  if (baseTokens.length === 0 || candTokens.length === 0) {
    throw new Error("Both --baseline and --candidate commands are required.");
  }

  const hashFn = createHashFn(redact);
  const diffOpts = { floatTolerance, ignoreKeyOrder, ignoreJsonWhitespace, redact, stderrMode, scrubPatterns, hashFn };
  const runs = Math.max(1, Number(repeat) || 1);

  let matched = 0;
  const baseTimes = [];
  const candTimes = [];
  const mismatches = [];

  for (const c of cases) {
    const caseId = redact ? `sha256:${hashFn(JSON.stringify(c))}` : c.id;
    let lastBase = null;
    let lastCand = null;
    for (let r = 0; r < runs; r += 1) {
      lastBase = executeProcessSync(baseTokens, c, { cwd, timeoutMs });
      lastCand = executeProcessSync(candTokens, c, { cwd, timeoutMs });
      baseTimes.push(lastBase.elapsedMs);
      candTimes.push(lastCand.elapsedMs);
    }

    const caseProblems = compareCliExecutionPair(caseId, lastBase, lastCand, diffOpts);
    if (caseProblems.length === 0) {
      matched += 1;
    } else {
      mismatches.push(...caseProblems);
    }
  }

  return buildOracleSummary("cli", redact, cases.length, matched, baseTimes, candTimes, mismatches);
}

/**
 * Non-blocking async CLI differential oracle supporting AbortSignal cancellation and progress updates.
 */
export async function runCliOracleAsync(options) {
  const {
    baselineCmd,
    candidateCmd,
    cases,
    redact = false,
    floatTolerance = 0,
    ignoreKeyOrder = false,
    ignoreJsonWhitespace = false,
    stderrMode = "exact",
    scrubPatterns = [],
    repeat = 1,
    timeoutMs = 15000,
    cwd = process.cwd(),
    signal = null,
    onProgress = null,
  } = options;

  const baseTokens = splitCommand(baselineCmd || "");
  const candTokens = splitCommand(candidateCmd || "");
  if (baseTokens.length === 0 || candTokens.length === 0) {
    throw new Error("Both --baseline and --candidate commands are required.");
  }

  const hashFn = createHashFn(redact);
  const diffOpts = { floatTolerance, ignoreKeyOrder, ignoreJsonWhitespace, redact, stderrMode, scrubPatterns, hashFn };
  const runs = Math.max(1, Number(repeat) || 1);

  let matched = 0;
  const baseTimes = [];
  const candTimes = [];
  const mismatches = [];

  for (let idx = 0; idx < cases.length; idx += 1) {
    const c = cases[idx];
    const caseId = redact ? `sha256:${hashFn(JSON.stringify(c))}` : c.id;
    let lastBase = null;
    let lastCand = null;
    for (let r = 0; r < runs; r += 1) {
      lastBase = await executeProcessAsync(baseTokens, c, { cwd, timeoutMs, signal });
      lastCand = await executeProcessAsync(candTokens, c, { cwd, timeoutMs, signal });
      baseTimes.push(lastBase.elapsedMs);
      candTimes.push(lastCand.elapsedMs);
    }

    const caseProblems = compareCliExecutionPair(caseId, lastBase, lastCand, diffOpts);
    if (caseProblems.length === 0) {
      matched += 1;
    } else {
      mismatches.push(...caseProblems);
    }

    if (typeof onProgress === "function") {
      onProgress({ completed: idx + 1, total: cases.length, matched });
    }
    if (signal?.aborted) {
      break;
    }
  }

  return buildOracleSummary("cli", redact, cases.length, matched, baseTimes, candTimes, mismatches);
}

function normalizeHeaderValue(name, value) {
  if (value === null || value === undefined) return null;
  if (name === "content-type") {
    return value.split(";")[0].trim().toLowerCase();
  }
  return value.trim();
}

/**
 * Replay identical HTTP requests against baseline and shadow candidate servers without following
 * redirects, comparing status codes, tracked headers, and byte-level bodies.
 */
export async function runHttpOracle(options) {
  const {
    baselineUrl,
    candidateUrl,
    cases,
    redact = false,
    floatTolerance = 0,
    ignoreKeyOrder = false,
    ignoreJsonWhitespace = false,
    scrubPatterns = [],
    compareHeaders = DEFAULT_COMPARE_HEADERS,
    timeoutMs = 15000,
    signal = null,
  } = options;

  if (!baselineUrl || !candidateUrl) {
    throw new Error("Both --baseline-url and --candidate-url are required for HTTP oracle mode.");
  }

  const baseRoot = baselineUrl.replace(/\/+$/, "");
  const candRoot = candidateUrl.replace(/\/+$/, "");
  const trackedHeaders = compareHeaders.map((h) => h.toLowerCase());
  const hashFn = createHashFn(redact);
  const diffOpts = { floatTolerance, ignoreKeyOrder, ignoreJsonWhitespace, redact, scrubPatterns, hashFn };

  let matched = 0;
  const baseTimes = [];
  const candTimes = [];
  const mismatches = [];

  async function sendOne(rootUrl, c) {
    const url = `${rootUrl}${c.path.startsWith("/") ? c.path : `/${c.path}`}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const onExternalAbort = () => controller.abort();
    if (signal) {
      if (signal.aborted) controller.abort();
      else signal.addEventListener("abort", onExternalAbort, { once: true });
    }
    const started = performance.now();
    try {
      const resp = await fetch(url, {
        method: c.method || "GET",
        headers: c.headers || {},
        body: ["GET", "HEAD"].includes((c.method || "GET").toUpperCase()) ? undefined : c.body,
        redirect: "manual",
        signal: controller.signal,
      });
      const buf = Buffer.from(await resp.arrayBuffer());
      const headers = {};
      for (const h of trackedHeaders) {
        headers[h] = normalizeHeaderValue(h, resp.headers.get(h));
      }
      return {
        errorClass: null,
        message: null,
        status: resp.status,
        headers,
        body: buf,
        elapsedMs: Number((performance.now() - started).toFixed(2)),
      };
    } catch (err) {
      const isTimeout = err?.name === "AbortError";
      return {
        errorClass: isTimeout ? "TIMEOUT" : "TRANSPORT_ERROR",
        message: isTimeout ? `HTTP request to ${rootUrl} timed out after ${timeoutMs}ms.` : `HTTP request to ${rootUrl} failed (${err.code || err.message}).`,
        status: null,
        headers: {},
        body: Buffer.alloc(0),
        elapsedMs: Number((performance.now() - started).toFixed(2)),
      };
    } finally {
      clearTimeout(timer);
      if (signal) {
        signal.removeEventListener("abort", onExternalAbort);
      }
    }
  }

  for (const c of cases) {
    const caseId = redact ? `sha256:${hashFn(JSON.stringify(c))}` : c.id;
    const baseRes = await sendOne(baseRoot, c);
    const candRes = await sendOne(candRoot, c);

    baseTimes.push(baseRes.elapsedMs);
    candTimes.push(candRes.elapsedMs);

    const caseProblems = [];
    if (baseRes.errorClass || candRes.errorClass) {
      if (baseRes.errorClass) {
        caseProblems.push({ caseId, channel: "baseline_http", diffClass: baseRes.errorClass, firstDiffByte: -1, hint: baseRes.message });
      }
      if (candRes.errorClass) {
        caseProblems.push({ caseId, channel: "candidate_http", diffClass: candRes.errorClass, firstDiffByte: -1, hint: candRes.message });
      }
    } else {
      if (baseRes.status !== candRes.status) {
        caseProblems.push({
          caseId,
          channel: "http_status",
          diffClass: "HTTP_STATUS_MISMATCH",
          firstDiffByte: -1,
          baselineStatus: baseRes.status,
          candidateStatus: candRes.status,
          hint: `HTTP status diverged (${baseRes.status} -> ${candRes.status}).`,
        });
      }

      for (const h of trackedHeaders) {
        if (baseRes.headers[h] !== candRes.headers[h]) {
          caseProblems.push({
            caseId,
            channel: `http_header:${h}`,
            diffClass: "HTTP_HEADER_MISMATCH",
            firstDiffByte: -1,
            hint: redact
              ? `Response header "${h}" diverged.`
              : `Header "${h}" diverged (${baseRes.headers[h] ?? "absent"} -> ${candRes.headers[h] ?? "absent"}).`,
          });
        }
      }

      const bodyDiff = classifyByteDiff(baseRes.body, candRes.body, diffOpts);
      if (!bodyDiff.matched) {
        const entry = { caseId, channel: "http_body", ...bodyDiff };
        if (!redact) {
          entry.baselinePreview = baseRes.body.toString("utf8").slice(0, 160);
          entry.candidatePreview = candRes.body.toString("utf8").slice(0, 160);
        }
        caseProblems.push(entry);
      }
    }

    if (caseProblems.length === 0) {
      matched += 1;
    } else {
      mismatches.push(...caseProblems);
    }
  }

  return buildOracleSummary("http", redact, cases.length, matched, baseTimes, candTimes, mismatches);
}
