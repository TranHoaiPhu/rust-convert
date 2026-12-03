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
  runHttpOracle,
  splitCommand,
} from "../src/oracle/diff-oracle.js";
import { formatOracleTerminal } from "../src/reporters/formatters.js";

test("splitCommand preserves Windows backslashes inside quoted paths while unescaping quotes", () => {
  const tokens = splitCommand('"C:\\Program Files\\nodejs\\node.exe" "C:\\work\\app.mjs" --msg "say \\"hi\\""');
  assert.deepEqual(tokens, [
    "C:\\Program Files\\nodejs\\node.exe",
    "C:\\work\\app.mjs",
    "--msg",
    'say "hi"',
  ]);
});

test("classifyByteDiff detects exact, JSON ASCII escaping, key order, float tolerance, CRLF, and JSON value path", () => {
  const exact = classifyByteDiff(Buffer.from('{"a":1}'), Buffer.from('{"a":1}'));
  assert.equal(exact.matched, true);
  assert.equal(exact.diffClass, "EXACT_MATCH");

  // Python json.dumps default ensure_ascii=True vs Rust serde_json raw UTF-8
  const pyJson = Buffer.from('{"icon":"\\ud83d\\udd25","n":1}', "utf8");
  const rsJson = Buffer.from('{"icon":"\u{1F525}","n":1}', "utf8");
  const asciiTrap = classifyByteDiff(pyJson, rsJson);
  assert.equal(asciiTrap.matched, false);
  assert.equal(asciiTrap.diffClass, "JSON_ASCII_ESCAPE_MISMATCH");
  assert.equal(asciiTrap.firstDiffByte, 9);

  // Key order mismatch
  const keyOrderStrict = classifyByteDiff(Buffer.from('{"a":1,"b":2}'), Buffer.from('{"b":2,"a":1}'));
  assert.equal(keyOrderStrict.matched, false);
  assert.equal(keyOrderStrict.diffClass, "JSON_KEY_ORDER_MISMATCH");
  const keyOrderLoose = classifyByteDiff(Buffer.from('{"a":1,"b":2}'), Buffer.from('{"b":2,"a":1}'), {
    ignoreKeyOrder: true,
  });
  assert.equal(keyOrderLoose.matched, true);

  // Float tolerance
  const floatStrict = classifyByteDiff(Buffer.from('{"x":1.0000001}'), Buffer.from('{"x":1.0000002}'));
  assert.equal(floatStrict.matched, false);
  assert.equal(floatStrict.diffClass, "JSON_VALUE_MISMATCH");
  assert.equal(floatStrict.jsonPath, "$.x");

  const floatTol = classifyByteDiff(Buffer.from('{"x":1.0000001}'), Buffer.from('{"x":1.0000002}'), {
    floatTolerance: 1e-5,
  });
  assert.equal(floatTol.matched, true);
  assert.equal(floatTol.diffClass, "NUMERIC_FLOAT_TOLERANCE_MATCH");

  // CRLF vs LF
  const crlf = classifyByteDiff(Buffer.from("line1\r\nline2\r\n"), Buffer.from("line1\nline2\n"));
  assert.equal(crlf.matched, false);
  assert.equal(crlf.diffClass, "LINE_ENDING_MISMATCH");
});

test("runCliOracle executes real subprocesses, catches ASCII escape drift, and redacts sensitive payloads", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rc-oracle-cli-"));
  try {
    const baselineScript = path.join(dir, "baseline.mjs");
    const badCandidate = path.join(dir, "candidate_bad.mjs");
    const goodCandidate = path.join(dir, "candidate_good.mjs");
    const casesFile = path.join(dir, "cases.jsonl");

    // Baseline simulates Python json.dumps(ensure_ascii=True)
    fs.writeFileSync(
      baselineScript,
      `const raw = process.argv[2] || "";
const escaped = JSON.stringify({ prompt: raw }).replace(/[\\u007f-\\uffff]/g, (c) => "\\\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
process.stdout.write(escaped + "\\n");
`,
      "utf8"
    );

    // Bad candidate emits raw UTF-8 (serde_json default)
    fs.writeFileSync(
      badCandidate,
      `const raw = process.argv[2] || "";
process.stdout.write(JSON.stringify({ prompt: raw }) + "\\n");
`,
      "utf8"
    );

    // Good candidate mirrors baseline byte-for-byte
    fs.copyFileSync(baselineScript, goodCandidate);

    const secretMarker = "SECRET_CUSTOMER_PROMPT_999";
    fs.writeFileSync(
      casesFile,
      [
        JSON.stringify({ id: "plain", args: ["hello world"] }),
        JSON.stringify({ id: "emoji-secret", args: [`${secretMarker} \u{1F525}`] }),
      ].join("\n") + "\n",
      "utf8"
    );

    const cases = loadCasesJsonl(casesFile);
    const badReport = runCliOracle({
      baselineCmd: `"${process.execPath}" "${baselineScript}"`,
      candidateCmd: `"${process.execPath}" "${badCandidate}"`,
      cases,
      redact: true,
    });

    assert.equal(badReport.ok, false);
    assert.equal(badReport.matchedCases, 1);
    assert.equal(badReport.failedCases, 1);
    assert.equal(badReport.mismatches[0].diffClass, "JSON_ASCII_ESCAPE_MISMATCH");

    // Zero-Prompt-Read verification: raw secret must NEVER appear in JSON or formatted output.
    const serialized = JSON.stringify(badReport) + formatOracleTerminal(badReport);
    assert.equal(serialized.includes(secretMarker), false);
    assert.equal(serialized.includes("emoji-secret"), false);

    const goodReport = runCliOracle({
      baselineCmd: `"${process.execPath}" "${baselineScript}"`,
      candidateCmd: `"${process.execPath}" "${goodCandidate}"`,
      cases,
      redact: true,
    });
    assert.equal(goodReport.ok, true);
    assert.equal(goodReport.parityPct, 100);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("runHttpOracle replays live HTTP shadow traffic and detects response mismatches with redaction", async () => {
  const startServer = (mode) =>
    new Promise((resolve) => {
      const server = http.createServer((req, res) => {
        const chunks = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", () => {
          const body = Buffer.concat(chunks).toString("utf8");
          res.setHeader("content-type", "application/json");
          if (req.url === "/v1/ok") {
            res.statusCode = 200;
            res.end(JSON.stringify({ ok: true, echo: body }));
            return;
          }
          res.statusCode = 200;
          if (mode === "baseline") {
            res.end('{"msg":"CONFIDENTIAL_TOKEN \\ud83d\\udd25"}');
          } else {
            res.end('{"msg":"CONFIDENTIAL_TOKEN \u{1F525}"}');
          }
        });
      });
      server.listen(0, "127.0.0.1", () => {
        const addr = server.address();
        resolve({ server, url: `http://127.0.0.1:${addr.port}` });
      });
    });

  const base = await startServer("baseline");
  const cand = await startServer("candidate");

  try {
    const report = await runHttpOracle({
      baselineUrl: base.url,
      candidateUrl: cand.url,
      redact: true,
      cases: [
        { id: "h1", method: "POST", path: "/v1/ok", headers: { "content-type": "text/plain" }, body: "ping" },
        { id: "h2", method: "GET", path: "/v1/emoji", headers: {} },
      ],
    });

    assert.equal(report.ok, false);
    assert.equal(report.matchedCases, 1);
    assert.equal(report.failedCases, 1);
    assert.equal(report.mismatches[0].diffClass, "JSON_ASCII_ESCAPE_MISMATCH");
    assert.equal(JSON.stringify(report).includes("CONFIDENTIAL_TOKEN"), false);
  } finally {
    base.server.close();
    cand.server.close();
  }
});
