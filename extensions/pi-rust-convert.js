import path from "node:path";
import { assessRepository } from "../src/analyzer/assess.js";
import { lockGuard, verifyGuard } from "../src/guard/test-guard.js";
import { addMemoryRule, listMemoryRules } from "../src/memory/ledger.js";
import { loadCasesJsonl, runCliOracle, runHttpOracle } from "../src/oracle/diff-oracle.js";
import { buildMigrationPlan } from "../src/planner/migration-plan.js";
import {
  formatAssessTerminal,
  formatGuardTerminal,
  formatOracleTerminal,
  formatPlanMarkdown,
} from "../src/reporters/formatters.js";

function resolveTarget(inputPath, ctx) {
  const base = (ctx && ctx.cwd) || process.cwd();
  if (!inputPath || !String(inputPath).trim()) {
    return base;
  }
  return path.resolve(base, String(inputPath).trim());
}

/**
 * Native Pi coding agent extension for rust-convert.
 * Exposes polyglot portability assessment, migration planning, anti-test-weakening guard,
 * differential oracle execution, and Loop-3 memory ledger tools plus TUI slash commands.
 */
export default function rustConvertPiExtension(pi) {
  pi.registerTool({
    name: "rust_convert_assess",
    label: "Rust Convert Assess",
    description:
      "Assess a polyglot repository to classify every module into port-hot-path, port-batch-ffi, keep-in-host, or blocked, flagging FFI-chatter loops and semantic parity traps.",
    parameters: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "Target repository directory (defaults to current working directory).",
        },
        format: {
          type: "string",
          enum: ["text", "json"],
          description: "Output format (text or json).",
        },
      },
      additionalProperties: false,
    },
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const target = resolveTarget(params?.path, ctx);
      const report = assessRepository(target);
      const text = params?.format === "json"
        ? JSON.stringify(report, null, 2)
        : formatAssessTerminal(report);
      return {
        content: [{ type: "text", text }],
        details: {
          target: report.target,
          recommendation: report.recommendation,
          summary: report.summary,
          startHere: report.startHere,
        },
      };
    },
  });

  pi.registerTool({
    name: "rust_convert_plan",
    label: "Rust Convert Plan",
    description:
      "Generate a wave-ordered Rust migration plan with an explicit Keep-in-Host ledger, FFI boundary strategy, crate substitution table, and 3-loop verification protocol.",
    parameters: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "Target repository directory (defaults to current working directory).",
        },
        format: {
          type: "string",
          enum: ["markdown", "json"],
          description: "Output format (markdown or json).",
        },
      },
      additionalProperties: false,
    },
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const target = resolveTarget(params?.path, ctx);
      const plan = buildMigrationPlan(target);
      const text = params?.format === "json"
        ? JSON.stringify(plan, null, 2)
        : formatPlanMarkdown(plan);
      return {
        content: [{ type: "text", text }],
        details: {
          target: plan.target,
          recommendation: plan.recommendation,
          strategy: plan.strategy.mode,
          waves: plan.waves.length,
          keepInHost: plan.keepInHost.length,
          blocked: plan.blocked.length,
        },
      };
    },
  });

  pi.registerTool({
    name: "rust_convert_guard",
    label: "Rust Convert Guard",
    description:
      "Lock test/assertion baselines before porting or verify that no assertions were weakened (e.g. assert_eq! -> is_ok()), tests skipped/deleted, fixtures altered, or stubs left behind.",
    parameters: {
      type: "object",
      required: ["action"],
      properties: {
        action: {
          type: "string",
          enum: ["lock", "verify"],
          description: "Snapshot baseline ('lock') or check integrity ('verify').",
        },
        path: {
          type: "string",
          description: "Target repository directory (defaults to current working directory).",
        },
        stateless: {
          type: "boolean",
          description: "Verify Rust hygiene and weak-only test files even without a prior lockfile.",
        },
      },
      additionalProperties: false,
    },
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const target = resolveTarget(params?.path, ctx);
      if (params.action === "lock") {
        const res = lockGuard(target);
        return {
          content: [
            {
              type: "text",
              text: `Locked guard baseline at ${res.lockPath} (${res.testFiles} test files, ${res.testCases} tests, ${res.strictAssertions} strict assertions, ${res.fixtureCount} golden fixtures).`,
            },
          ],
          details: res,
        };
      }
      const res = verifyGuard(target, { stateless: Boolean(params?.stateless) });
      return {
        content: [{ type: "text", text: formatGuardTerminal(res) }],
        details: {
          ok: res.ok,
          violations: res.violations.length,
          checkedTestFiles: res.checkedTestFiles,
          checkedFixtures: res.checkedFixtures,
        },
      };
    },
  });

  pi.registerTool({
    name: "rust_convert_oracle",
    label: "Rust Convert Oracle",
    description:
      "Run a byte-level differential oracle comparing legacy baseline vs Rust candidate (CLI or HTTP shadow), classifying silent traps (JSON ASCII escaping, key order, CRLF) with optional --redact zero-payload-read mode.",
    parameters: {
      type: "object",
      required: ["casesPath"],
      properties: {
        mode: {
          type: "string",
          enum: ["cli", "http"],
          description: "Execution mode: 'cli' (default) or 'http'.",
        },
        baseline: {
          type: "string",
          description: "Baseline CLI command or base URL.",
        },
        candidate: {
          type: "string",
          description: "Candidate Rust CLI command or base URL.",
        },
        casesPath: {
          type: "string",
          description: "Path to JSONL file of test cases.",
        },
        redact: {
          type: "boolean",
          description: "Zero-payload-read mode: log only byte offset, length, hashes, and diff class.",
        },
        floatTolerance: {
          type: "number",
          description: "Optional relative float tolerance (default 0 for exact match).",
        },
      },
      additionalProperties: false,
    },
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const casesFull = resolveTarget(params.casesPath, ctx);
      const cases = loadCasesJsonl(casesFull);
      const report = params?.mode === "http"
        ? await runHttpOracle({
            baselineUrl: params.baseline,
            candidateUrl: params.candidate,
            cases,
            redact: Boolean(params.redact),
            floatTolerance: Number(params.floatTolerance) || 0,
          })
        : runCliOracle({
            baselineCmd: params.baseline,
            candidateCmd: params.candidate,
            cases,
            redact: Boolean(params.redact),
            floatTolerance: Number(params.floatTolerance) || 0,
            cwd: (ctx && ctx.cwd) || process.cwd(),
          });
      return {
        content: [{ type: "text", text: formatOracleTerminal(report) }],
        details: {
          ok: report.ok,
          parityPct: report.parityPct,
          matchedCases: report.matchedCases,
          totalCases: report.totalCases,
          distinctDifferences: report.distinctDifferences.length,
        },
      };
    },
  });

  pi.registerTool({
    name: "rust_convert_memory",
    label: "Rust Convert Memory",
    description:
      "Record or list Loop-3 permanent migration rules discovered during PR review or differential shadow debugging.",
    parameters: {
      type: "object",
      required: ["action"],
      properties: {
        action: {
          type: "string",
          enum: ["list", "add"],
          description: "List existing rules or add a new permanent rule.",
        },
        path: {
          type: "string",
          description: "Target repository directory (defaults to current working directory).",
        },
        rule: {
          type: "string",
          description: "One-sentence engineering invariant to persist (required when action is 'add').",
        },
        category: {
          type: "string",
          description: "Rule category (e.g. parity, ffi, error-handling, cutover).",
        },
        trap: {
          type: "string",
          description: "Optional trap ID (e.g. PY-JSON-ASCII, FFI-CHATTER-STREAM).",
        },
      },
      additionalProperties: false,
    },
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const target = resolveTarget(params?.path, ctx);
      if (params.action === "add") {
        const res = addMemoryRule(target, {
          rule: params.rule,
          category: params.category,
          trap: params.trap,
        });
        return {
          content: [{ type: "text", text: `${res.added ? "Recorded" : "Exists"} ${res.entry.id}: ${res.entry.rule}` }],
          details: res,
        };
      }
      const rules = listMemoryRules(target);
      const text = rules.length === 0
        ? "No migration memory rules recorded yet."
        : rules.map((r) => `${r.id} [${r.category}]: ${r.rule}`).join("\n");
      return {
        content: [{ type: "text", text }],
        details: { total: rules.length },
      };
    },
  });

  pi.registerCommand("rust-convert-assess", {
    description: "Assess repository Rust portability, FFI-chatter risks, and Keep-vs-Port verdicts",
    handler: async (args, ctx) => {
      const target = resolveTarget(args, ctx);
      const report = assessRepository(target);
      ctx.ui.notify(
        `rust-convert assess [${report.recommendation}]: ${report.summary.portHotPath} hot-path, ${report.summary.portBatchFfi} batch-ffi, ${report.summary.keepInHost} keep-in-host, ${report.summary.blocked} blocked`,
        report.summary.blocked > 0 ? "warning" : "info"
      );
    },
  });

  pi.registerCommand("rust-convert-plan", {
    description: "Summarize wave-ordered Rust migration strategy and Keep-in-Host ledger",
    handler: async (args, ctx) => {
      const target = resolveTarget(args, ctx);
      const plan = buildMigrationPlan(target);
      ctx.ui.notify(
        `rust-convert plan [${plan.strategy.mode}]: ${plan.waves.length} wave(s), ${plan.keepInHost.length} kept in host, ${plan.blocked.length} blocked`,
        "info"
      );
    },
  });

  pi.registerCommand("rust-convert-guard", {
    description: "Verify test/assertion integrity against .rust-convert/guard-lock.json",
    handler: async (args, ctx) => {
      const target = resolveTarget(args, ctx);
      const res = verifyGuard(target);
      ctx.ui.notify(
        `rust-convert guard: ${res.ok ? "PASS" : "FAIL"} (${res.violations.length} violation(s) across ${res.checkedTestFiles} test files)`,
        res.ok ? "info" : "warning"
      );
    },
  });
}
