/**
 * Zero-dependency JSON-RPC 2.0 stdio MCP server exposing rust-convert tools.
 * Supports both newline-delimited JSON and `Content-Length` framing.
 *
 * @module
 */
import process from "node:process";
import { assessRepository } from "../analyzer/assess.js";
import { TOOL_NAME, VERSION } from "../constants.js";
import { verifyGuard } from "../guard/integrity-guard.js";
import { addMemoryRule, listMemoryRules, removeMemoryRule } from "../memory/ledger.js";
import { loadCasesJsonl, runCliOracleAsync, runHttpOracle } from "../oracle/diff-oracle.js";
import { buildMigrationPlan } from "../planner/migration-plan.js";
import {
  formatAssessTerminal,
  formatGuardTerminal,
  formatOracleTerminal,
  formatPlanMarkdown,
} from "../reporters/formatters.js";

/** MCP protocol versions negotiated by the server in preference order. */
export const SUPPORTED_PROTOCOL_VERSIONS = Object.freeze([
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
]);

const DEFAULT_PROTOCOL_VERSION = "2025-06-18";

const READ_ONLY_ANNOTATIONS = Object.freeze({
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
});

/** Tool definitions exposed through MCP `tools/list`. */
export const MCP_TOOLS = Object.freeze([
  {
    name: "assess_rust_portability",
    description:
      "Analyze a repository across 11 languages and classify each unit into port-hot-path, port-batch-ffi, keep-in-host, or blocked with FFI boundary and semantic trap evidence.",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "Target repository or directory path (default: current working directory)",
        },
      },
    },
  },
  {
    name: "plan_rust_migration",
    description:
      "Generate a wave-ordered Rust migration plan with Keep-in-Host ledger, crate substitution matrix, equivalence contract, and kill-switch rollout checklist.",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "Target repository or directory path (default: current working directory)",
        },
      },
    },
  },
  {
    name: "verify_test_guard",
    description:
      "Verify that test assertions were not weakened, commented out, laundered, or skipped and that golden fixtures match their locked SHA-256 baseline.",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "Target repository directory (default: current working directory)",
        },
        against: {
          type: "string",
          description: "Optional Git ref (e.g. origin/main) to anchor baseline against self-relocking",
        },
        stateless: {
          type: "boolean",
          description: "Run stateless anti-weakening checks when no guard-lock.json exists",
        },
        allow_test_edits: {
          type: "boolean",
          description: "Allow non-weakening edits to locked test files",
        },
        allow_fixture_update: {
          type: "boolean",
          description: "Allow intentional golden fixture hash updates (deletions still fail)",
        },
      },
    },
  },
  {
    name: "run_diff_oracle",
    description:
      "Run CLI or HTTP differential parity verification comparing legacy baseline vs Rust candidate with exact JSON tokenization, byte-offset diff clustering, and redaction.",
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    inputSchema: {
      type: "object",
      required: ["cases_path"],
      properties: {
        mode: {
          type: "string",
          enum: ["cli", "http"],
          description: "Oracle transport mode: cli (default) or http",
        },
        cases_path: {
          type: "string",
          description: "Path to JSONL test cases file",
        },
        baseline_cmd: {
          type: "string",
          description: "Legacy baseline command (required when mode=cli)",
        },
        candidate_cmd: {
          type: "string",
          description: "Rust candidate command (required when mode=cli)",
        },
        baseline_url: {
          type: "string",
          description: "Legacy baseline base URL (required when mode=http)",
        },
        candidate_url: {
          type: "string",
          description: "Rust candidate base URL (required when mode=http)",
        },
        redact: {
          type: "boolean",
          description: "Redact raw payloads and JSON keys using salted hashes (default: true)",
        },
        stderr_mode: {
          type: "string",
          enum: ["exact", "ignore", "normalized"],
          description: "Stderr comparison mode for CLI oracle (default: exact)",
        },
        scrub: {
          type: "array",
          items: { type: "string" },
          description: "Regex patterns to scrub nondeterministic values before diffing",
        },
        repeat: {
          type: "integer",
          description: "Repeat count per case for median timing (default: 1)",
        },
        ignore_key_order: {
          type: "boolean",
          description: "Allow differing JSON object key order",
        },
        ignore_json_whitespace: {
          type: "boolean",
          description: "Allow differing JSON outside-token whitespace only",
        },
        float_tolerance: {
          type: "number",
          description: "Allowed relative float tolerance (default: 0, exact)",
        },
        compare_headers: {
          type: "array",
          items: { type: "string" },
          description: "HTTP response headers to compare when mode=http",
        },
        timeout_ms: {
          type: "integer",
          description: "Per-case timeout in milliseconds (default: 15000)",
        },
      },
    },
  },
  {
    name: "manage_memory_rules",
    description:
      "List, add, or remove Loop-3 permanent migration invariants stored in .rust-convert/memory.json and .rust-convert/RULES.md.",
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["list", "add", "remove"],
          description: "Operation to perform (default: list)",
        },
        path: {
          type: "string",
          description: "Target repository directory (default: current working directory)",
        },
        rule: {
          type: "string",
          description: "Permanent invariant text (required when action=add)",
        },
        category: {
          type: "string",
          description: "Optional rule category (e.g. byte-parity, numeric-parity, ffi-boundary)",
        },
        trap: {
          type: "string",
          description: "Optional trap ID (e.g. PY-JSON-ASCII, JS-UTF16-INDEX)",
        },
        evidence: {
          type: "string",
          description: "Optional oracle cluster or PR reference",
        },
        id: {
          type: "string",
          description: "Rule ID such as MEM-001 (required when action=remove)",
        },
      },
    },
  },
]);

function jsonRpcResult(id, result) {
  return { jsonrpc: "2.0", id, result };
}

function jsonRpcError(id, code, message, data) {
  const err = { code, message };
  if (data !== undefined) {
    err.data = data;
  }
  return { jsonrpc: "2.0", id: id ?? null, error: err };
}

function toolSuccess(text, structured) {
  return {
    content: [{ type: "text", text }],
    structuredContent: structured,
    isError: false,
  };
}

function toolFailure(text, structured) {
  const payload = {
    content: [{ type: "text", text }],
    isError: true,
  };
  if (structured !== undefined) {
    payload.structuredContent = structured;
  }
  return payload;
}

async function callMcpTool(name, rawArgs) {
  const args = rawArgs && typeof rawArgs === "object" ? rawArgs : {};
  try {
    if (name === "assess_rust_portability") {
      const target = typeof args.path === "string" && args.path.trim() ? args.path.trim() : ".";
      const report = assessRepository(target);
      return toolSuccess(formatAssessTerminal(report), report);
    }

    if (name === "plan_rust_migration") {
      const target = typeof args.path === "string" && args.path.trim() ? args.path.trim() : ".";
      const plan = buildMigrationPlan(target);
      return toolSuccess(formatPlanMarkdown(plan), plan);
    }

    if (name === "verify_test_guard") {
      const target = typeof args.path === "string" && args.path.trim() ? args.path.trim() : ".";
      const res = verifyGuard(target, {
        stateless: Boolean(args.stateless),
        allowTestEdits: Boolean(args.allow_test_edits),
        allowFixtureUpdate: Boolean(args.allow_fixture_update),
        againstRef: typeof args.against === "string" && args.against.trim() ? args.against.trim() : null,
      });
      const text = formatGuardTerminal(res);
      return res.ok ? toolSuccess(text, res) : toolFailure(text, res);
    }

    if (name === "run_diff_oracle") {
      if (typeof args.cases_path !== "string" || !args.cases_path.trim()) {
        return toolFailure("Error: cases_path is required.");
      }
      const mode = args.mode === "http" ? "http" : "cli";
      const redact = args.redact !== false;
      const cases = loadCasesJsonl(args.cases_path.trim());
      const scrubPatterns = Array.isArray(args.scrub)
        ? args.scrub.filter((s) => typeof s === "string")
        : [];
      const compareHeaders = Array.isArray(args.compare_headers)
        ? args.compare_headers.filter((h) => typeof h === "string").map((h) => h.toLowerCase())
        : undefined;
      const timeoutMs =
        typeof args.timeout_ms === "number" && Number.isFinite(args.timeout_ms) && args.timeout_ms > 0
          ? args.timeout_ms
          : 15000;
      const floatTolerance =
        typeof args.float_tolerance === "number" && Number.isFinite(args.float_tolerance) && args.float_tolerance >= 0
          ? args.float_tolerance
          : 0;
      const repeat =
        typeof args.repeat === "number" && Number.isFinite(args.repeat) && args.repeat >= 1
          ? Math.floor(args.repeat)
          : 1;
      const stderrMode =
        args.stderr_mode === "ignore" || args.stderr_mode === "normalized" ? args.stderr_mode : "exact";

      const report =
        mode === "http"
          ? await runHttpOracle({
              baselineUrl: args.baseline_url,
              candidateUrl: args.candidate_url,
              cases,
              redact,
              floatTolerance,
              ignoreKeyOrder: Boolean(args.ignore_key_order),
              ignoreJsonWhitespace: Boolean(args.ignore_json_whitespace),
              scrubPatterns,
              compareHeaders,
              timeoutMs,
            })
          : await runCliOracleAsync({
              baselineCmd: args.baseline_cmd,
              candidateCmd: args.candidate_cmd,
              cases,
              redact,
              floatTolerance,
              ignoreKeyOrder: Boolean(args.ignore_key_order),
              ignoreJsonWhitespace: Boolean(args.ignore_json_whitespace),
              stderrMode,
              scrubPatterns,
              repeat,
              timeoutMs,
            });
      const text = formatOracleTerminal(report);
      return report.ok ? toolSuccess(text, report) : toolFailure(text, report);
    }

    if (name === "manage_memory_rules") {
      const target = typeof args.path === "string" && args.path.trim() ? args.path.trim() : ".";
      const action = typeof args.action === "string" ? args.action : "list";
      if (action === "list") {
        const rules = listMemoryRules(target);
        const text =
          rules.length === 0
            ? "No memory rules recorded in .rust-convert/memory.json"
            : rules.map((r) => `${r.id} [${r.category}${r.trap ? `/${r.trap}` : ""}]: ${r.rule}`).join("\n");
        return toolSuccess(text, { rules });
      }
      if (action === "add") {
        const res = addMemoryRule(target, {
          rule: args.rule,
          category: args.category,
          trap: args.trap,
          evidence: args.evidence,
        });
        const text = `${res.added ? "Recorded" : "Already exists"} ${res.entry.id}: ${res.entry.rule} (total: ${res.total})`;
        return toolSuccess(text, res);
      }
      if (action === "remove") {
        if (typeof args.id !== "string" || !args.id.trim()) {
          return toolFailure("Error: id is required when action=remove.");
        }
        const res = removeMemoryRule(target, args.id.trim());
        const text = `${res.removed ? `Removed ${args.id}` : `Not found: ${args.id}`} (remaining: ${res.total})`;
        return toolSuccess(text, res);
      }
      return toolFailure(`Error: unknown action "${action}". Expected list, add, or remove.`);
    }

    return null;
  } catch (err) {
    return toolFailure(`Error: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/**
 * Process a single decoded JSON-RPC 2.0 message. Returns null for notifications.
 */
export async function handleMcpRequest(msg) {
  if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
    return jsonRpcError(msg?.id, -32600, "Invalid Request");
  }

  const isNotification = !Object.prototype.hasOwnProperty.call(msg, "id") || msg.id === undefined;
  const { id, method, params } = msg;

  if (method === "notifications/initialized" || method === "notifications/cancelled") {
    return null;
  }

  if (method === "initialize") {
    const requested = typeof params?.protocolVersion === "string" ? params.protocolVersion : "";
    const negotiated = SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
      ? requested
      : DEFAULT_PROTOCOL_VERSION;
    return jsonRpcResult(id, {
      protocolVersion: negotiated,
      capabilities: {
        tools: {},
      },
      serverInfo: {
        name: TOOL_NAME,
        version: VERSION,
      },
    });
  }

  if (method === "ping") {
    return isNotification ? null : jsonRpcResult(id, {});
  }

  if (method === "tools/list") {
    return jsonRpcResult(id, { tools: MCP_TOOLS });
  }

  if (method === "tools/call") {
    const toolName = params?.name;
    if (typeof toolName !== "string" || !toolName) {
      return jsonRpcError(id, -32602, "Invalid params: missing tool name");
    }
    const result = await callMcpTool(toolName, params?.arguments);
    if (result === null) {
      return jsonRpcError(id, -32602, `Unknown tool: ${toolName}`);
    }
    return jsonRpcResult(id, result);
  }

  if (isNotification) {
    return null;
  }
  return jsonRpcError(id, -32601, `Method not found: ${method}`);
}

/**
 * Start a JSON-RPC 2.0 stdio MCP server supporting newline-delimited JSON and Content-Length framing.
 */
export function startMcpServer(input = process.stdin, output = process.stdout) {
  let buffer = Buffer.alloc(0);
  let framingMode = "auto";
  let queue = Promise.resolve();

  const sendMessage = (payload) => {
    const body = JSON.stringify(payload);
    if (framingMode === "content-length") {
      const bytes = Buffer.byteLength(body, "utf8");
      output.write(`Content-Length: ${bytes}\r\n\r\n${body}`);
    } else {
      output.write(`${body}\n`);
    }
  };

  const dispatchRaw = (rawText) => {
    queue = queue.then(async () => {
      let msg;
      try {
        msg = JSON.parse(rawText);
      } catch (err) {
        sendMessage(jsonRpcError(null, -32700, `Parse error: ${err.message}`));
        return;
      }
      const response = await handleMcpRequest(msg);
      if (response !== null) {
        sendMessage(response);
      }
    });
  };

  const drainBuffer = () => {
    while (buffer.length > 0) {
      const asAscii = buffer.subarray(0, Math.min(buffer.length, 64)).toString("ascii");
      if (/^\s*Content-Length:/i.test(asAscii)) {
        const sepIdx = buffer.indexOf("\r\n\r\n");
        if (sepIdx === -1) {
          return;
        }
        const header = buffer.subarray(0, sepIdx).toString("ascii");
        const match = /Content-Length:\s*(\d+)/i.exec(header);
        if (!match) {
          buffer = buffer.subarray(sepIdx + 4);
          continue;
        }
        const len = Number.parseInt(match[1], 10);
        const bodyStart = sepIdx + 4;
        if (buffer.length < bodyStart + len) {
          return;
        }
        framingMode = "content-length";
        const body = buffer.subarray(bodyStart, bodyStart + len).toString("utf8");
        buffer = buffer.subarray(bodyStart + len);
        if (body.trim()) {
          dispatchRaw(body);
        }
        continue;
      }

      const nlIdx = buffer.indexOf(0x0a);
      if (nlIdx === -1) {
        return;
      }
      const line = buffer.subarray(0, nlIdx).toString("utf8").trim();
      buffer = buffer.subarray(nlIdx + 1);
      if (line) {
        if (framingMode === "auto") {
          framingMode = "ndjson";
        }
        dispatchRaw(line);
      }
    }
  };

  input.on("data", (chunk) => {
    const bufChunk = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
    buffer = Buffer.concat([buffer, bufChunk]);
    drainBuffer();
  });

  input.on("end", () => {
    const leftover = buffer.toString("utf8").trim();
    if (leftover && !/^Content-Length:/i.test(leftover)) {
      dispatchRaw(leftover);
    }
  });

  input.resume();
  return {
    flush: () => queue,
  };
}
