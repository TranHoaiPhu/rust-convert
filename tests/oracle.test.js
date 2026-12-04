import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  classifyByteDiff,
  loadCasesJsonl,
  runCliOracle,
  runCliOracleAsync,
  runHttpOracle,
  splitCommand,
} from "../src/oracle/diff-oracle.js";
import { formatOracleTerminal } from "../src/reporters/formatters.js";

function closeServer(server) {
  return new Promise((resolve) => {
    server.closeAllConnections?.();
    server.close(() => resolve());
  });
}

test("splitCommand preserves Windows backslashes inside quoted paths while unescaping quotes", () => {
  const tokens = splitCommand('"C:\\Program Files\\nodejs\\node.exe" "C:\\work\\app.mjs" --msg "say \\"hi\\""');
  assert.deepEqual(tokens, [
    "C:\\Program Files\\nodejs\\node.exe",
    "C:\\work\\app.mjs",
    "--msg",
    'say "hi"',
  ]);
});

test("classifyByteDiff handles int64 precision, 1.0 vs 1, true whitespace, invalid UTF-8, and redacted JSON keys", () => {
  // Int64 collision beyond 2^53 MUST NOT pass even with ignoreJsonWhitespace
  const int64 = classifyByteDiff(
    Buffer.from('{"id":9007199254740993}'),
    Buffer.from('{"id":9007199254740992}'),
    { ignoreJsonWhitespace: true }
  );
  assert.equal(int64.matched, false);
  assert.equal(int64.diffClass, "JSON_VALUE_MISMATCH");

  // 1.0 vs 1 MUST be JSON_NUMERIC_FORMAT_MISMATCH and MUST NOT pass with ignoreJsonWhitespace
  const numFmt = classifyByteDiff(Buffer.from('{"n":1.0}'), Buffer.from('{"n":1}'), {
    ignoreJsonWhitespace: true,
  });
  assert.equal(numFmt.matched, false);
  assert.equal(numFmt.diffClass, "JSON_NUMERIC_FORMAT_MISMATCH");

  // Genuine whitespace-only JSON difference
  const wsStrict = classifyByteDiff(Buffer.from('{"a": 1, "b": 2}'), Buffer.from('{"a":1,"b":2}'));
  assert.equal(wsStrict.matched, false);
  assert.equal(wsStrict.diffClass, "JSON_WHITESPACE_MISMATCH");
  const wsLoose = classifyByteDiff(Buffer.from('{"a": 1, "b": 2}'), Buffer.from('{"a":1,"b":2}'), {
    ignoreJsonWhitespace: true,
  });
  assert.equal(wsLoose.matched, true);

  // Invalid UTF-8 bytes must be BINARY_BYTE_MISMATCH (never LINE_ENDING_MISMATCH or false match)
  const invalidUtf8 = classifyByteDiff(
    Buffer.from([0x7b, 0x22, 0x61, 0x22, 0x3a, 0x22, 0xff, 0x22, 0x7d]),
    Buffer.from([0x7b, 0x22, 0x61, 0x22, 0x3a, 0x22, 0xfe, 0x22, 0x7d]),
    { ignoreJsonWhitespace: true }
  );
  assert.equal(invalidUtf8.matched, false);
  assert.equal(invalidUtf8.diffClass, "BINARY_BYTE_MISMATCH");

  // Redacted JSON key diff must NEVER leak sensitive object key names
  const redactedKey = classifyByteDiff(
    Buffer.from('{"alice@corp.com":1}'),
    Buffer.from('{"alice@corp.com":2}'),
    { redact: true }
  );
  assert.equal(redactedKey.matched, false);
  assert.equal(JSON.stringify(redactedKey).includes("alice@corp.com"), false);
  assert.equal(redactedKey.jsonPath, "$.#k0");

  // Python json.dumps default ensure_ascii=True vs Rust serde_json raw UTF-8
  const pyJson = Buffer.from('{"icon":"\\ud83d\\udd25","n":1}', "utf8");
  const rsJson = Buffer.from('{"icon":"\u{1F525}","n":1}', "utf8");
  const asciiTrap = classifyByteDiff(pyJson, rsJson);
  assert.equal(asciiTrap.matched, false);
  assert.equal(asciiTrap.diffClass, "JSON_ASCII_ESCAPE_MISMATCH");

  // Key order and float tolerance
  assert.equal(
    classifyByteDiff(Buffer.from('{"a":1,"b":2}'), Buffer.from('{"b":2,"a":1}'), { ignoreKeyOrder: true }).matched,
    true
  );
  assert.equal(
    classifyByteDiff(Buffer.from('{"x":1.0000001}'), Buffer.from('{"x":1.0000002}'), { floatTolerance: 1e-5 }).matched,
    true
  );
});

test("loadCasesJsonl never leaks raw payload excerpts on malformed JSON lines", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rc-badjsonl-"));
  try {
    const cf = path.join(dir, "cases.jsonl");
    fs.writeFileSync(cf, "SECRET-TOKEN-abc123 customer\n", "utf8");
    assert.throws(
      () => loadCasesJsonl(cf),
      (err) => err.message.includes("line 1") && !err.message.includes("SECRET-TOKEN")
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("runCliOracle catches ASCII escape drift, handles per-case timeouts without aborting, supports stderr/scrub, and redacts", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rc-oracle-cli-"));
  try {
    const baselineScript = path.join(dir, "baseline.mjs");
    const badCandidate = path.join(dir, "candidate_bad.mjs");
    const hangScript = path.join(dir, "hang.mjs");
    const stderrScript = path.join(dir, "stderr.mjs");

    fs.writeFileSync(
      baselineScript,
      `const raw = process.argv[2] || "";
const escaped = JSON.stringify({ prompt: raw }).replace(/[\\u007f-\\uffff]/g, (c) => "\\\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
process.stdout.write(escaped + "\\n");
`,
      "utf8"
    );
    fs.writeFileSync(
      badCandidate,
      `const raw = process.argv[2] || "";
process.stdout.write(JSON.stringify({ prompt: raw }) + "\\n");
`,
      "utf8"
    );
    fs.writeFileSync(
      hangScript,
      `if (process.argv[2] === "hang") { setTimeout(() => {}, 5000); } else { process.stdout.write("ok\\n"); }\n`,
      "utf8"
    );
    fs.writeFileSync(
      stderrScript,
      `process.stderr.write("warning: deprecation\\n"); process.stdout.write("ts=2026-12-04T10:00:00Z ok\\n");\n`,
      "utf8"
    );

    const secretMarker = "SECRET_CUSTOMER_PROMPT_999";
    const cases = [
      { id: "plain", args: ["hello world"], stdin: "", env: {} },
      { id: "emoji-secret", args: [`${secretMarker} \u{1F525}`], stdin: "", env: {} },
    ];

    const badReport = runCliOracle({
      baselineCmd: `"${process.execPath}" "${baselineScript}"`,
      candidateCmd: `"${process.execPath}" "${badCandidate}"`,
      cases,
      redact: true,
    });
    assert.equal(badReport.ok, false);
    assert.equal(badReport.mismatches[0].diffClass, "JSON_ASCII_ESCAPE_MISMATCH");
    const serialized = JSON.stringify(badReport) + formatOracleTerminal(badReport);
    assert.equal(serialized.includes(secretMarker), false);
    assert.equal(serialized.includes("emoji-secret"), false);

    // Timeout on case 1 must record TIMEOUT and still run case 2
    const timeoutReport = runCliOracle({
      baselineCmd: `"${process.execPath}" -e "process.stdout.write('ok\\n')"`,
      candidateCmd: `"${process.execPath}" "${hangScript}"`,
      cases: [
        { id: "t1", args: ["hang"], stdin: "", env: {} },
        { id: "t2", args: ["fast"], stdin: "", env: {} },
      ],
      timeoutMs: 900,
    });
    assert.equal(timeoutReport.ok, false);
    assert.equal(timeoutReport.matchedCases, 1);
    assert.equal(timeoutReport.mismatches[0].diffClass, "TIMEOUT");

    // --stderr ignore + --scrub regex
    const scrubReport = await runCliOracleAsync({
      baselineCmd: `"${process.execPath}" "${stderrScript}"`,
      candidateCmd: `"${process.execPath}" -e "process.stdout.write('ts=2099-01-01T00:00:00Z ok\\n')"`,
      cases: [{ id: "s1", args: [], stdin: "", env: {} }],
      stderrMode: "ignore",
      scrubPatterns: ["\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}Z"],
      repeat: 2,
    });
    assert.equal(scrubReport.ok, true);
    assert.ok(scrubReport.timing.baselineMedianMs >= 0);

    // AbortSignal cancellation in runCliOracleAsync
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 400);
    const aborted = await runCliOracleAsync({
      baselineCmd: `"${process.execPath}" -e "process.stdout.write('ok\\n')"`,
      candidateCmd: `"${process.execPath}" "${hangScript}"`,
      cases: [{ id: "ab1", args: ["hang"], stdin: "", env: {} }],
      timeoutMs: 5000,
      signal: ac.signal,
    });
    assert.equal(aborted.ok, false);
    assert.equal(aborted.mismatches[0].diffClass, "ABORTED");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("runHttpOracle enforces manual redirects, compares headers, handles transport errors, and redacts", async () => {
  const startServer = (mode) =>
    new Promise((resolve) => {
      const server = http.createServer((req, res) => {
        if (req.url === "/redir") {
          res.writeHead(mode === "baseline" ? 301 : 302, { location: "/final" });
          res.end();
          return;
        }
        if (req.url === "/ctype") {
          res.writeHead(200, { "content-type": mode === "baseline" ? "text/plain" : "application/json" });
          res.end("ok");
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(mode === "baseline" ? '{"k":"CONFIDENTIAL \\ud83d\\udd25"}' : '{"k":"CONFIDENTIAL \u{1F525}"}');
      });
      server.listen(0, "127.0.0.1", () => resolve({ server, url: `http://127.0.0.1:${server.address().port}` }));
    });

  const base = await startServer("baseline");
  const cand = await startServer("candidate");
  try {
    const report = await runHttpOracle({
      baselineUrl: base.url,
      candidateUrl: cand.url,
      redact: true,
      cases: [
        { id: "r1", method: "GET", path: "/redir", headers: {} },
        { id: "r2", method: "GET", path: "/ctype", headers: {} },
        { id: "r3", method: "GET", path: "/emoji", headers: {} },
      ],
    });
    assert.equal(report.ok, false);
    const classes = new Set(report.mismatches.map((m) => m.diffClass));
    assert.ok(classes.has("HTTP_STATUS_MISMATCH"), "301 vs 302 redirect must not be auto-followed");
    assert.ok(classes.has("HTTP_HEADER_MISMATCH"), "content-type mismatch must be detected");
    assert.ok(classes.has("JSON_ASCII_ESCAPE_MISMATCH"));
    assert.equal(JSON.stringify(report).includes("CONFIDENTIAL"), false);

    // Connection refused must produce TRANSPORT_ERROR mismatch rather than throwing
    const refused = await runHttpOracle({
      baselineUrl: "http://127.0.0.1:1",
      candidateUrl: "http://127.0.0.1:1",
      cases: [{ id: "x", method: "GET", path: "/", headers: {} }],
      timeoutMs: 1000,
    });
    assert.equal(refused.ok, false);
    assert.ok(refused.mismatches.some((m) => m.diffClass === "TRANSPORT_ERROR"));
  } finally {
    await closeServer(base.server);
    await closeServer(cand.server);
  }
});
