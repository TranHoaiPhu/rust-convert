import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { VERSION } from "../src/constants.js";
import { lockGuard } from "../src/guard/integrity-guard.js";
import { MCP_TOOLS, handleMcpRequest } from "../src/mcp/server.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BIN_PATH = path.join(REPO_ROOT, "bin", "rust-convert.js");
const EXAMPLE_DIR = path.join(REPO_ROOT, "examples", "polyglot-service");

test("MCP request handler negotiates protocol version, lists 5 tools, and executes assess/plan/guard/oracle/memory", async () => {
  const initRes = await handleMcpRequest({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-11-25" },
  });
  assert.equal(initRes.result.protocolVersion, "2025-11-25");
  assert.equal(initRes.result.serverInfo.name, "rust-convert");
  assert.equal(initRes.result.serverInfo.version, VERSION);

  const fallbackInit = await handleMcpRequest({
    jsonrpc: "2.0",
    id: 2,
    method: "initialize",
    params: { protocolVersion: "1999-01-01" },
  });
  assert.equal(fallbackInit.result.protocolVersion, "2025-06-18");

  const notif = await handleMcpRequest({
    jsonrpc: "2.0",
    method: "notifications/initialized",
  });
  assert.equal(notif, null);

  const listRes = await handleMcpRequest({ jsonrpc: "2.0", id: 3, method: "tools/list" });
  assert.equal(listRes.result.tools.length, MCP_TOOLS.length);
  assert.deepEqual(
    listRes.result.tools.map((t) => t.name),
    [
      "assess_rust_portability",
      "plan_rust_migration",
      "verify_test_guard",
      "run_diff_oracle",
      "manage_memory_rules",
    ]
  );

  const assessRes = await handleMcpRequest({
    jsonrpc: "2.0",
    id: 4,
    method: "tools/call",
    params: { name: "assess_rust_portability", arguments: { path: EXAMPLE_DIR } },
  });
  assert.equal(assessRes.result.isError, false);
  assert.equal(assessRes.result.structuredContent.recommendation, "selective-migration");
  assert.match(assessRes.result.content[0].text, /src\/stream_router/);

  const planRes = await handleMcpRequest({
    jsonrpc: "2.0",
    id: 5,
    method: "tools/call",
    params: { name: "plan_rust_migration", arguments: { path: EXAMPLE_DIR } },
  });
  assert.equal(planRes.result.isError, false);
  assert.match(planRes.result.content[0].text, /Rust Migration Plan/);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rc-mcp-"));
  try {
    fs.mkdirSync(path.join(tmp, "tests"), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, "tests", "codec.test.js"),
      'import assert from "node:assert/strict";\nassert.equal(1 + 1, 2);\n',
      "utf8"
    );
    lockGuard(tmp);

    const guardPass = await handleMcpRequest({
      jsonrpc: "2.0",
      id: 6,
      method: "tools/call",
      params: { name: "verify_test_guard", arguments: { path: tmp } },
    });
    assert.equal(guardPass.result.isError, false);
    assert.equal(guardPass.result.structuredContent.ok, true);

    // Weakening assertion must return isError=true
    fs.writeFileSync(
      path.join(tmp, "tests", "codec.test.js"),
      'import assert from "node:assert/strict";\n// assert.equal(1 + 1, 2);\nassert.ok(true);\n',
      "utf8"
    );
    const guardFail = await handleMcpRequest({
      jsonrpc: "2.0",
      id: 7,
      method: "tools/call",
      params: { name: "verify_test_guard", arguments: { path: tmp } },
    });
    assert.equal(guardFail.result.isError, true);
    assert.equal(guardFail.result.structuredContent.ok, false);

    // Memory add + list + remove
    const memAdd = await handleMcpRequest({
      jsonrpc: "2.0",
      id: 8,
      method: "tools/call",
      params: {
        name: "manage_memory_rules",
        arguments: { action: "add", path: tmp, rule: "Match ensure_ascii=True escaping", trap: "PY-JSON-ASCII" },
      },
    });
    assert.equal(memAdd.result.isError, false);
    assert.equal(memAdd.result.structuredContent.entry.id, "MEM-001");

    const memList = await handleMcpRequest({
      jsonrpc: "2.0",
      id: 9,
      method: "tools/call",
      params: { name: "manage_memory_rules", arguments: { action: "list", path: tmp } },
    });
    assert.equal(memList.result.structuredContent.rules.length, 1);

    // Oracle CLI call (redacted by default)
    const casesPath = path.join(tmp, "cases.jsonl");
    fs.writeFileSync(casesPath, '{"id":"c1","input":"hi"}\n', "utf8");
    const nodeBin = JSON.stringify(process.execPath);
    const oracleRes = await handleMcpRequest({
      jsonrpc: "2.0",
      id: 10,
      method: "tools/call",
      params: {
        name: "run_diff_oracle",
        arguments: {
          mode: "cli",
          cases_path: casesPath,
          baseline_cmd: `${nodeBin} -e "process.stdout.write(JSON.stringify({ok:true}))"`,
          candidate_cmd: `${nodeBin} -e "process.stdout.write(JSON.stringify({ok:true}))"`,
        },
      },
    });
    assert.equal(oracleRes.result.isError, false);
    assert.equal(oracleRes.result.structuredContent.ok, true);
    assert.equal(oracleRes.result.structuredContent.redacted, true);

    // Unknown tool & unknown method return JSON-RPC errors
    const unknownTool = await handleMcpRequest({
      jsonrpc: "2.0",
      id: 11,
      method: "tools/call",
      params: { name: "does_not_exist" },
    });
    assert.equal(unknownTool.error.code, -32602);

    const unknownMethod = await handleMcpRequest({
      jsonrpc: "2.0",
      id: 12,
      method: "resources/unknown",
    });
    assert.equal(unknownMethod.error.code, -32601);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("CLI --mcp stdio server handles newline-delimited JSON and Content-Length framing", async () => {
  const runSession = (inputPayload) =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [BIN_PATH, "--mcp"], {
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
      let stdout = "";
      let stderr = "";
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error("MCP stdio server timed out"));
      }, 5000);
      child.stdout.on("data", (d) => {
        stdout += d.toString("utf8");
      });
      child.stderr.on("data", (d) => {
        stderr += d.toString("utf8");
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        resolve({ code, stdout, stderr });
      });
      child.stdin.write(inputPayload);
      child.stdin.end();
    });

  // 1. NDJSON framing
  const ndjson = [
    JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } }),
    JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" }),
  ].join("\n") + "\n";

  const res1 = await runSession(ndjson);
  assert.equal(res1.code, 0, res1.stderr);
  const lines = res1.stdout.trim().split(/\r?\n/).map((l) => JSON.parse(l));
  assert.equal(lines.length, 2);
  assert.equal(lines[0].id, 1);
  assert.equal(lines[0].result.serverInfo.name, "rust-convert");
  assert.equal(lines[1].id, 2);
  assert.deepEqual(lines[1].result, {});

  // 2. Content-Length framing
  const body = JSON.stringify({ jsonrpc: "2.0", id: 99, method: "tools/list" });
  const framed = `Content-Length: ${Buffer.byteLength(body, "utf8")}\r\n\r\n${body}`;
  const res2 = await runSession(framed);
  assert.equal(res2.code, 0, res2.stderr);
  assert.match(res2.stdout, /^Content-Length: \d+\r\n\r\n/);
  const jsonStart = res2.stdout.indexOf("\r\n\r\n") + 4;
  const parsed = JSON.parse(res2.stdout.slice(jsonStart));
  assert.equal(parsed.id, 99);
  assert.equal(parsed.result.tools.length, 5);
});
