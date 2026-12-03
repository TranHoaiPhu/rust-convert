import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

function shortHash(bufOrStr) {
  return crypto.createHash("sha256").update(bufOrStr).digest("hex").slice(0, 12);
}

/**
 * Split a command string into executable + argv while respecting single and double quotes.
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

function firstDiffByteOffset(a, b) {
  const minLen = Math.min(a.length, b.length);
  for (let i = 0; i < minLen; i += 1) {
    if (a[i] !== b[i]) {
      return i;
    }
  }
  return a.length === b.length ? -1 : minLen;
}

function deepCompareJson(a, b, floatTolerance, currentPath = "$") {
  if (a === b) {
    return { equal: true, usedFloatTolerance: false };
  }
  if (typeof a === "number" && typeof b === "number") {
    if (Number.isNaN(a) && Number.isNaN(b)) {
      return { equal: true, usedFloatTolerance: false };
    }
    if (floatTolerance > 0) {
      const scale = Math.max(1, Math.abs(a), Math.abs(b));
      if (Math.abs(a - b) <= floatTolerance * scale) {
        return { equal: true, usedFloatTolerance: true };
      }
    }
    return { equal: false, path: currentPath, kind: "number" };
  }
  if (a === null || b === null || typeof a !== typeof b) {
    return { equal: false, path: currentPath, kind: `${a === null ? "null" : typeof a}->${b === null ? "null" : typeof b}` };
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b)) {
      return { equal: false, path: currentPath, kind: "array-mismatch" };
    }
    if (a.length !== b.length) {
      return { equal: false, path: currentPath, kind: `array-len:${a.length}->${b.length}` };
    }
    let usedTol = false;
    for (let i = 0; i < a.length; i += 1) {
      const res = deepCompareJson(a[i], b[i], floatTolerance, `${currentPath}[${i}]`);
      if (!res.equal) {
        return res;
      }
      usedTol = usedTol || res.usedFloatTolerance;
    }
    return { equal: true, usedFloatTolerance: usedTol };
  }
  if (typeof a === "object") {
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    const setB = new Set(keysB);
    for (const key of keysA) {
      if (!setB.has(key)) {
        return { equal: false, path: `${currentPath}.${key}`, kind: "missing-key" };
      }
    }
    const setA = new Set(keysA);
    for (const key of keysB) {
      if (!setA.has(key)) {
        return { equal: false, path: `${currentPath}.${key}`, kind: "extra-key" };
      }
    }
    let usedTol = false;
    for (const key of keysA) {
      const res = deepCompareJson(a[key], b[key], floatTolerance, `${currentPath}.${key}`);
      if (!res.equal) {
        return res;
      }
      usedTol = usedTol || res.usedFloatTolerance;
    }
    return { equal: true, usedFloatTolerance: usedTol };
  }
  return { equal: false, path: currentPath, kind: "value" };
}

function sameKeyOrderRecursive(a, b) {
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") {
    return true;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    return a.every((item, idx) => sameKeyOrderRecursive(item, b[idx]));
  }
  if (Array.isArray(a) !== Array.isArray(b)) {
    return false;
  }
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) {
    return false;
  }
  for (let i = 0; i < keysA.length; i += 1) {
    if (keysA[i] !== keysB[i]) {
      return false;
    }
    if (!sameKeyOrderRecursive(a[keysA[i]], b[keysB[i]])) {
      return false;
    }
  }
  return true;
}

/**
 * Compare baseline and candidate byte buffers and classify exact semantic traps
 * (ASCII surrogate escapes vs raw UTF-8, key ordering, CRLF vs LF, float tolerance, JSON path).
 */
export function classifyByteDiff(baseBuf, candBuf, options = {}) {
  const { floatTolerance = 0, ignoreKeyOrder = false, ignoreJsonWhitespace = false } = options;
  const firstDiffByte = firstDiffByteOffset(baseBuf, candBuf);

  const fingerprint = {
    baselineLen: baseBuf.length,
    candidateLen: candBuf.length,
    baselineSha256: shortHash(baseBuf),
    candidateSha256: shortHash(candBuf),
    firstDiffByte,
  };

  if (firstDiffByte === -1) {
    return { matched: true, diffClass: "EXACT_MATCH", ...fingerprint };
  }

  const baseText = baseBuf.toString("utf8");
  const candText = candBuf.toString("utf8");

  if (baseText.replace(/\r\n/g, "\n") === candText.replace(/\r\n/g, "\n")) {
    return {
      matched: false,
      diffClass: "LINE_ENDING_MISMATCH",
      hint: "Outputs match after normalizing CRLF/LF line endings.",
      ...fingerprint,
    };
  }

  // Attempt JSON semantic classification to surface silent serialization traps.
  try {
    const parsedBase = JSON.parse(baseText);
    const parsedCand = JSON.parse(candText);
    const semantic = deepCompareJson(parsedBase, parsedCand, floatTolerance);

    if (semantic.equal) {
      const hasAsciiEscapeDiff =
        (/\\u[0-9a-fA-F]{4}/.test(baseText) && !/\\u[0-9a-fA-F]{4}/.test(candText)) ||
        (!/\\u[0-9a-fA-F]{4}/.test(baseText) && /\\u[0-9a-fA-F]{4}/.test(candText));

      if (hasAsciiEscapeDiff) {
        return {
          matched: false,
          diffClass: "JSON_ASCII_ESCAPE_MISMATCH",
          hint: "Parsed JSON is identical, but one side escapes non-ASCII/emoji as \\uXXXX (e.g. Python json.dumps ensure_ascii=True) while the other emits raw UTF-8 (serde_json).",
          ...fingerprint,
        };
      }

      if (!sameKeyOrderRecursive(parsedBase, parsedCand)) {
        return {
          matched: Boolean(ignoreKeyOrder),
          diffClass: "JSON_KEY_ORDER_MISMATCH",
          hint: "Parsed JSON values match, but object key order differs (use IndexMap or BTreeMap in Rust).",
          ...fingerprint,
        };
      }

      if (semantic.usedFloatTolerance) {
        return {
          matched: true,
          diffClass: "NUMERIC_FLOAT_TOLERANCE_MATCH",
          hint: `Matched within --float-tolerance ${floatTolerance}.`,
          ...fingerprint,
        };
      }

      const compactBase = JSON.stringify(parsedBase);
      const compactCand = JSON.stringify(parsedCand);
      if (compactBase === compactCand) {
        return {
          matched: Boolean(ignoreJsonWhitespace),
          diffClass: "JSON_WHITESPACE_MISMATCH",
          hint: "Parsed JSON and key order match, but separator whitespace differs (e.g. Python ', ' vs compact ',').",
          ...fingerprint,
        };
      }

      return {
        matched: false,
        diffClass: "JSON_NUMERIC_FORMAT_MISMATCH",
        hint: "Parsed JSON values are equal, but wire representation differs (e.g. 1 vs 1.0 or exponent formatting).",
        ...fingerprint,
      };
    }

    return {
      matched: false,
      diffClass: "JSON_VALUE_MISMATCH",
      jsonPath: semantic.path,
      jsonKind: semantic.kind,
      hint: `JSON diverged at ${semantic.path} (${semantic.kind}).`,
      ...fingerprint,
    };
  } catch {
    // Non-JSON payload; fall back to raw byte classification.
  }

  return {
    matched: false,
    diffClass: "RAW_BYTE_MISMATCH",
    hint: `First byte divergence at offset ${firstDiffByte} (baseline ${baseBuf.length}B vs candidate ${candBuf.length}B).`,
    ...fingerprint,
  };
}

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
    } catch (err) {
      throw new Error(`Invalid JSON on line ${index + 1} of ${casesPath}: ${err.message}`);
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

function executeProcess(tokens, caseItem, options) {
  const [cmd, ...baseArgs] = tokens;
  const started = performance.now();
  const proc = spawnSync(cmd, [...baseArgs, ...caseItem.args], {
    cwd: options.cwd || process.cwd(),
    input: caseItem.stdin,
    env: { ...process.env, ...caseItem.env },
    timeout: options.timeoutMs || 15000,
    maxBuffer: 16 * 1024 * 1024,
    windowsHide: true,
  });
  const elapsedMs = Number((performance.now() - started).toFixed(2));
  if (proc.error) {
    throw new Error(`Failed to execute "${cmd}": ${proc.error.message}`);
  }
  return {
    exitCode: proc.status ?? -1,
    stdout: Buffer.isBuffer(proc.stdout) ? proc.stdout : Buffer.from(proc.stdout || ""),
    stderr: Buffer.isBuffer(proc.stderr) ? proc.stderr : Buffer.from(proc.stderr || ""),
    elapsedMs,
  };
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

/**
 * Run deterministic differential oracle between baseline and candidate CLI commands.
 * In --redact mode, zero input or output content is included in the returned report.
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
    timeoutMs = 15000,
    cwd = process.cwd(),
  } = options;

  const baseTokens = splitCommand(baselineCmd);
  const candTokens = splitCommand(candidateCmd);
  if (baseTokens.length === 0 || candTokens.length === 0) {
    throw new Error("Both --baseline and --candidate commands are required.");
  }

  let matched = 0;
  let baselineTotalMs = 0;
  let candidateTotalMs = 0;
  const mismatches = [];

  for (const c of cases) {
    const caseId = redact ? `sha256:${shortHash(JSON.stringify(c))}` : c.id;
    const baseRes = executeProcess(baseTokens, c, { cwd, timeoutMs });
    const candRes = executeProcess(candTokens, c, { cwd, timeoutMs });

    baselineTotalMs += baseRes.elapsedMs;
    candidateTotalMs += candRes.elapsedMs;

    const caseProblems = [];
    if (baseRes.exitCode !== candRes.exitCode) {
      caseProblems.push({
        caseId,
        channel: "exit_code",
        diffClass: "EXIT_CODE_MISMATCH",
        firstDiffByte: -1,
        baselineExit: baseRes.exitCode,
        candidateExit: candRes.exitCode,
        hint: `Exit code diverged (${baseRes.exitCode} -> ${candRes.exitCode}).`,
      });
    }

    const stdoutDiff = classifyByteDiff(baseRes.stdout, candRes.stdout, {
      floatTolerance,
      ignoreKeyOrder,
      ignoreJsonWhitespace,
    });
    if (!stdoutDiff.matched) {
      const entry = { caseId, channel: "stdout", ...stdoutDiff };
      if (!redact) {
        entry.baselinePreview = baseRes.stdout.toString("utf8").slice(0, 160);
        entry.candidatePreview = candRes.stdout.toString("utf8").slice(0, 160);
      }
      caseProblems.push(entry);
    }

    const stderrDiff = classifyByteDiff(baseRes.stderr, candRes.stderr, {
      floatTolerance,
      ignoreKeyOrder,
      ignoreJsonWhitespace,
    });
    if (!stderrDiff.matched) {
      const entry = { caseId, channel: "stderr", ...stderrDiff };
      if (!redact) {
        entry.baselinePreview = baseRes.stderr.toString("utf8").slice(0, 160);
        entry.candidatePreview = candRes.stderr.toString("utf8").slice(0, 160);
      }
      caseProblems.push(entry);
    }

    if (caseProblems.length === 0) {
      matched += 1;
    } else {
      mismatches.push(...caseProblems);
    }
  }

  const total = cases.length;
  const parityPct = total > 0 ? Number(((matched / total) * 100).toFixed(2)) : 100;
  const speedup = candidateTotalMs > 0 ? Number((baselineTotalMs / candidateTotalMs).toFixed(2)) : null;

  return {
    schema: "rust-convert/oracle@1",
    mode: "cli",
    redacted: Boolean(redact),
    ok: matched === total,
    totalCases: total,
    matchedCases: matched,
    failedCases: total - matched,
    parityPct,
    timing: {
      baselineTotalMs: Number(baselineTotalMs.toFixed(2)),
      candidateTotalMs: Number(candidateTotalMs.toFixed(2)),
      speedupRatio: speedup,
    },
    distinctDifferences: summarizeClusters(mismatches),
    mismatches,
  };
}

/**
 * Replay identical HTTP requests against baseline and shadow candidate servers,
 * comparing status codes and byte-level bodies with optional zero-payload redaction.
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
    timeoutMs = 15000,
  } = options;

  const baseRoot = baselineUrl.replace(/\/+$/, "");
  const candRoot = candidateUrl.replace(/\/+$/, "");

  let matched = 0;
  let baselineTotalMs = 0;
  let candidateTotalMs = 0;
  const mismatches = [];

  async function sendOne(rootUrl, c) {
    const url = `${rootUrl}${c.path.startsWith("/") ? c.path : `/${c.path}`}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const started = performance.now();
    try {
      const resp = await fetch(url, {
        method: c.method || "GET",
        headers: c.headers || {},
        body: ["GET", "HEAD"].includes((c.method || "GET").toUpperCase()) ? undefined : c.body,
        signal: controller.signal,
      });
      const buf = Buffer.from(await resp.arrayBuffer());
      const elapsedMs = Number((performance.now() - started).toFixed(2));
      return { status: resp.status, body: buf, elapsedMs };
    } finally {
      clearTimeout(timer);
    }
  }

  for (const c of cases) {
    const caseId = redact ? `sha256:${shortHash(JSON.stringify(c))}` : c.id;
    const baseRes = await sendOne(baseRoot, c);
    const candRes = await sendOne(candRoot, c);

    baselineTotalMs += baseRes.elapsedMs;
    candidateTotalMs += candRes.elapsedMs;

    const caseProblems = [];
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

    const bodyDiff = classifyByteDiff(baseRes.body, candRes.body, {
      floatTolerance,
      ignoreKeyOrder,
      ignoreJsonWhitespace,
    });
    if (!bodyDiff.matched) {
      const entry = { caseId, channel: "http_body", ...bodyDiff };
      if (!redact) {
        entry.baselinePreview = baseRes.body.toString("utf8").slice(0, 160);
        entry.candidatePreview = candRes.body.toString("utf8").slice(0, 160);
      }
      caseProblems.push(entry);
    }

    if (caseProblems.length === 0) {
      matched += 1;
    } else {
      mismatches.push(...caseProblems);
    }
  }

  const total = cases.length;
  const parityPct = total > 0 ? Number(((matched / total) * 100).toFixed(2)) : 100;
  const speedup = candidateTotalMs > 0 ? Number((baselineTotalMs / candidateTotalMs).toFixed(2)) : null;

  return {
    schema: "rust-convert/oracle@1",
    mode: "http",
    redacted: Boolean(redact),
    ok: matched === total,
    totalCases: total,
    matchedCases: matched,
    failedCases: total - matched,
    parityPct,
    timing: {
      baselineTotalMs: Number(baselineTotalMs.toFixed(2)),
      candidateTotalMs: Number(candidateTotalMs.toFixed(2)),
      speedupRatio: speedup,
    },
    distinctDifferences: summarizeClusters(mismatches),
    mismatches,
  };
}
