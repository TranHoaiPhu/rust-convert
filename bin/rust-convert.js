#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { assessRepository } from "../src/analyzer/assess.js";
import { TOOL_NAME, VERSION } from "../src/constants.js";
import { lockGuard, verifyGuard } from "../src/guard/integrity-guard.js";
import { HARNESS_TARGETS, installSkills } from "../src/installer/harnesses.js";
import { addMemoryRule, listMemoryRules, removeMemoryRule } from "../src/memory/ledger.js";
import { loadCasesJsonl, runCliOracle, runHttpOracle } from "../src/oracle/diff-oracle.js";
import { startMcpServer } from "../src/mcp/server.js";
import { buildMigrationPlan } from "../src/planner/migration-plan.js";
import {
  formatAssessTerminal,
  formatGuardTerminal,
  formatOracleTerminal,
  formatPlanMarkdown,
} from "../src/reporters/formatters.js";
import { validatePluginRepository } from "../src/validator/plugin-check.js";

const VALID_STDERR_MODES = new Set(["exact", "ignore", "normalized"]);

function printHelp() {
  process.stdout.write(`${TOOL_NAME} v${VERSION} - Polyglot Rust migration triage, 3-loop differential oracle, and anti-test-weakening gate.

Usage:
  ${TOOL_NAME} assess [dir] [--json] [-o <file>]
      Analyze any codebase and classify each unit honestly into port-hot-path,
      port-batch-ffi, keep-in-host, or blocked, with FFI-chatter & semantic traps.

  ${TOOL_NAME} plan [dir] [--json] [-o <file>]
      Generate a phased wave-ordered migration plan, Keep-in-Host ledger,
      dependency substitution table, and 3-loop verification protocol.

  ${TOOL_NAME} guard lock [dir]
      Snapshot test file hashes, strict/weak assertion counts, and golden fixture hashes.

  ${TOOL_NAME} guard verify [dir] [--against <git-ref>] [--allow-test-edits] [--allow-fixture-update] [--stateless] [--json]
      Fail if assertions were weakened, commented out, laundered, or tautologized,
      tests dropped/skipped/focused, fixtures altered/deleted, or stubs/unsafe left behind.

  ${TOOL_NAME} oracle --baseline <cmd> --candidate <cmd> --cases <jsonl> [options]
  ${TOOL_NAME} oracle --http --baseline-url <url> --candidate-url <url> --cases <jsonl> [options]
      Run differential parity checks with exact JSON token comparison, byte-level
      first-diff fingerprinting, and privacy-preserving --redact mode.
      Options:
        --redact                    Log salted hashes, byte offsets, and structural classes only
        --stderr <mode>             Stderr comparison: exact (default), ignore, normalized
        --scrub <regex>             Scrub nondeterministic patterns before diff (repeatable)
        --repeat <n>                Repeat each case N times and report median timing (default: 1)
        --compare-headers <list>    Comma-separated HTTP headers to compare (HTTP mode)
        --float-tolerance <num>     Allow relative float delta (default: 0, exact)
        --ignore-key-order          Allow differing JSON object key order
        --ignore-json-whitespace    Allow differing JSON outside-token whitespace only
        --timeout <ms>              Per-case timeout in ms (default: 15000)
        --json                      Emit machine-readable JSON

  ${TOOL_NAME} memory add [dir] --rule <text> [--category <cat>] [--trap <id>] [--evidence <text>]
  ${TOOL_NAME} memory list [dir] [--json]
  ${TOOL_NAME} memory remove [dir] --id <MEM-XXX>
      Manage Loop-3 permanent engineering rules injected into agent sessions.

  ${TOOL_NAME} install [--agent <name> ...] [--scope project|user] [--dry-run] [--list]
      Install bundled skills non-invasively for supported coding-agent harnesses.

  ${TOOL_NAME} doctor [dir] [--json]
      Validate multi-harness plugin manifests, Pi extension paths, hooks, and SKILL.md files.

  ${TOOL_NAME} --mcp | ${TOOL_NAME} mcp
      Run as a zero-dependency JSON-RPC 2.0 stdio MCP server exposing assess, plan, guard, oracle, and memory tools.
`);
}

function requireValue(argv, index, flagName) {
  if (index + 1 >= argv.length || argv[index + 1].startsWith("--")) {
    throw new Error(`Missing value for ${flagName}.`);
  }
  return argv[index + 1];
}

function parsePositiveNumber(raw, flagName, allowZero = false) {
  const num = Number(raw);
  if (!Number.isFinite(num) || (allowZero ? num < 0 : num <= 0)) {
    throw new Error(`Invalid numeric value "${raw}" for ${flagName} (must be ${allowZero ? ">= 0" : "> 0"}).`);
  }
  return num;
}

function parseFlags(argv) {
  const positionals = [];
  const flags = { _: positionals, agents: [], scrubs: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      flags.help = true;
    } else if (arg === "--version" || arg === "-v") {
      flags.version = true;
    } else if (arg === "--mcp") {
      flags.mcp = true;
    } else if (arg === "--json") {
      flags.json = true;
    } else if (arg === "--redact") {
      flags.redact = true;
    } else if (arg === "--http") {
      flags.http = true;
    } else if (arg === "--stateless") {
      flags.stateless = true;
    } else if (arg === "--allow-fixture-update") {
      flags.allowFixtureUpdate = true;
    } else if (arg === "--allow-test-edits") {
      flags.allowTestEdits = true;
    } else if (arg === "--ignore-key-order") {
      flags.ignoreKeyOrder = true;
    } else if (arg === "--ignore-json-whitespace") {
      flags.ignoreJsonWhitespace = true;
    } else if (arg === "--dry-run") {
      flags.dryRun = true;
    } else if (arg === "--list") {
      flags.list = true;
    } else if (arg === "-o" || arg === "--output") {
      flags.output = requireValue(argv, i, arg);
      i += 1;
    } else if (arg === "--agent") {
      flags.agents.push(requireValue(argv, i, arg));
      i += 1;
    } else if (arg === "--scope") {
      flags.scope = requireValue(argv, i, arg);
      i += 1;
    } else if (arg === "--against") {
      flags.against = requireValue(argv, i, arg);
      i += 1;
    } else if (arg === "--baseline") {
      flags.baseline = requireValue(argv, i, arg);
      i += 1;
    } else if (arg === "--candidate") {
      flags.candidate = requireValue(argv, i, arg);
      i += 1;
    } else if (arg === "--baseline-url") {
      flags.baselineUrl = requireValue(argv, i, arg);
      i += 1;
    } else if (arg === "--candidate-url") {
      flags.candidateUrl = requireValue(argv, i, arg);
      i += 1;
    } else if (arg === "--cases") {
      flags.cases = requireValue(argv, i, arg);
      i += 1;
    } else if (arg === "--stderr") {
      const mode = requireValue(argv, i, arg);
      if (!VALID_STDERR_MODES.has(mode)) {
        throw new Error(`Invalid --stderr mode "${mode}". Expected exact, ignore, or normalized.`);
      }
      flags.stderr = mode;
      i += 1;
    } else if (arg === "--scrub") {
      const pattern = requireValue(argv, i, arg);
      try {
        new RegExp(pattern, "g");
      } catch (err) {
        throw new Error(`Invalid --scrub regex "${pattern}": ${err.message}`);
      }
      flags.scrubs.push(pattern);
      i += 1;
    } else if (arg === "--compare-headers") {
      flags.compareHeaders = requireValue(argv, i, arg)
        .split(",")
        .map((h) => h.trim().toLowerCase())
        .filter(Boolean);
      i += 1;
    } else if (arg === "--repeat") {
      flags.repeat = Math.floor(parsePositiveNumber(requireValue(argv, i, arg), arg, false));
      i += 1;
    } else if (arg === "--float-tolerance") {
      flags.floatTolerance = parsePositiveNumber(requireValue(argv, i, arg), arg, true);
      i += 1;
    } else if (arg === "--timeout") {
      flags.timeout = parsePositiveNumber(requireValue(argv, i, arg), arg, false);
      i += 1;
    } else if (arg === "--rule") {
      flags.rule = requireValue(argv, i, arg);
      i += 1;
    } else if (arg === "--category") {
      flags.category = requireValue(argv, i, arg);
      i += 1;
    } else if (arg === "--trap") {
      flags.trap = requireValue(argv, i, arg);
      i += 1;
    } else if (arg === "--evidence") {
      flags.evidence = requireValue(argv, i, arg);
      i += 1;
    } else if (arg === "--id") {
      flags.id = requireValue(argv, i, arg);
      i += 1;
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown flag: ${arg}`);
    } else {
      positionals.push(arg);
    }
  }
  return flags;
}

function writeOut(text, outputPath) {
  if (outputPath) {
    const resolved = path.resolve(outputPath);
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    fs.writeFileSync(resolved, text, "utf8");
    process.stdout.write(`Wrote ${resolved}\n`);
  } else {
    process.stdout.write(text);
  }
}

async function main() {
  const flags = parseFlags(process.argv.slice(2));
  if (flags.version) {
    process.stdout.write(`${VERSION}\n`);
    return;
  }
  const [command, ...rest] = flags._;
  if (flags.mcp || command === "mcp") {
    startMcpServer();
    return;
  }
  if (!command || flags.help) {
    printHelp();
    return;
  }

  if (command === "assess") {
    const target = rest[0] || ".";
    const report = assessRepository(target);
    const out = flags.json ? `${JSON.stringify(report, null, 2)}\n` : formatAssessTerminal(report);
    writeOut(out, flags.output);
    return;
  }

  if (command === "plan") {
    const target = rest[0] || ".";
    const plan = buildMigrationPlan(target);
    const out = flags.json ? `${JSON.stringify(plan, null, 2)}\n` : formatPlanMarkdown(plan);
    writeOut(out, flags.output);
    return;
  }

  if (command === "guard") {
    const sub = rest[0];
    const target = rest[1] || ".";
    if (sub === "lock") {
      const res = lockGuard(target);
      const out = flags.json
        ? `${JSON.stringify(res, null, 2)}\n`
        : `Locked guard baseline: ${res.lockPath}\nTest files: ${res.testFiles} | Cases: ${res.testCases} | Strict assertions: ${res.strictAssertions} | Weak assertions: ${res.weakAssertions} | Golden fixtures: ${res.fixtureCount}\n`;
      writeOut(out, flags.output);
      return;
    }
    if (sub === "verify") {
      const res = verifyGuard(target, {
        stateless: Boolean(flags.stateless),
        allowFixtureUpdate: Boolean(flags.allowFixtureUpdate),
        allowTestEdits: Boolean(flags.allowTestEdits),
        againstRef: flags.against || null,
      });
      const out = flags.json ? `${JSON.stringify(res, null, 2)}\n` : formatGuardTerminal(res);
      writeOut(out, flags.output);
      if (!res.ok) {
        process.exitCode = 1;
      }
      return;
    }
    throw new Error(`Unknown guard subcommand "${sub || ""}". Use "guard lock [dir]" or "guard verify [dir]".`);
  }

  if (command === "oracle") {
    if (!flags.cases) {
      throw new Error("Missing --cases <path-to-cases.jsonl>.");
    }
    const cases = loadCasesJsonl(flags.cases);
    const report = flags.http
      ? await runHttpOracle({
          baselineUrl: flags.baselineUrl,
          candidateUrl: flags.candidateUrl,
          cases,
          redact: Boolean(flags.redact),
          floatTolerance: flags.floatTolerance ?? 0,
          ignoreKeyOrder: Boolean(flags.ignoreKeyOrder),
          ignoreJsonWhitespace: Boolean(flags.ignoreJsonWhitespace),
          scrubPatterns: flags.scrubs,
          compareHeaders: flags.compareHeaders,
          timeoutMs: flags.timeout ?? 15000,
        })
      : runCliOracle({
          baselineCmd: flags.baseline,
          candidateCmd: flags.candidate,
          cases,
          redact: Boolean(flags.redact),
          floatTolerance: flags.floatTolerance ?? 0,
          ignoreKeyOrder: Boolean(flags.ignoreKeyOrder),
          ignoreJsonWhitespace: Boolean(flags.ignoreJsonWhitespace),
          stderrMode: flags.stderr || "exact",
          scrubPatterns: flags.scrubs,
          repeat: flags.repeat ?? 1,
          timeoutMs: flags.timeout ?? 15000,
        });
    const out = flags.json ? `${JSON.stringify(report, null, 2)}\n` : formatOracleTerminal(report);
    writeOut(out, flags.output);
    if (!report.ok) {
      process.exitCode = 1;
    }
    return;
  }

  if (command === "memory") {
    const sub = rest[0] || "list";
    const target = rest[1] || ".";
    if (sub === "add") {
      const res = addMemoryRule(target, {
        rule: flags.rule,
        category: flags.category,
        trap: flags.trap,
        evidence: flags.evidence,
      });
      const out = flags.json
        ? `${JSON.stringify(res, null, 2)}\n`
        : `${res.added ? "Recorded" : "Already exists"} ${res.entry.id}: ${res.entry.rule} (total: ${res.total})\n`;
      writeOut(out, flags.output);
      return;
    }
    if (sub === "list") {
      const rules = listMemoryRules(target);
      const out = flags.json
        ? `${JSON.stringify({ rules }, null, 2)}\n`
        : rules.length === 0
          ? "No memory rules recorded in .rust-convert/memory.json\n"
          : `${rules.map((r) => `${r.id} [${r.category}${r.trap ? `/${r.trap}` : ""}]: ${r.rule}`).join("\n")}\n`;
      writeOut(out, flags.output);
      return;
    }
    if (sub === "remove") {
      if (!flags.id) {
        throw new Error("Missing --id <MEM-XXX>.");
      }
      const res = removeMemoryRule(target, flags.id);
      writeOut(
        flags.json ? `${JSON.stringify(res, null, 2)}\n` : `${res.removed ? `Removed ${flags.id}` : `Not found: ${flags.id}`} (remaining: ${res.total})\n`,
        flags.output
      );
      return;
    }
    throw new Error(`Unknown memory subcommand "${sub}". Use add, list, or remove.`);
  }

  if (command === "install") {
    if (flags.list) {
      const lines = ["Supported harnesses:"];
      for (const [key, cfg] of Object.entries(HARNESS_TARGETS)) {
        lines.push(`  ${key.padEnd(12)} ${cfg.name}`);
        lines.push(`               Native: ${cfg.nativeInstall}`);
      }
      process.stdout.write(`${lines.join("\n")}\n`);
      return;
    }
    const agents = flags.agents.length > 0 ? flags.agents : ["agents"];
    const res = installSkills({
      agents,
      scope: flags.scope || "project",
      dryRun: Boolean(flags.dryRun),
    });
    if (flags.json) {
      process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
      return;
    }
    const prefix = flags.dryRun ? "[dry-run] " : "";
    for (const action of res.actions) {
      process.stdout.write(`${prefix}installed ${action.skill} -> ${action.destDir}\n`);
    }
    return;
  }

  if (command === "doctor") {
    const target = rest[0] || ".";
    const res = validatePluginRepository(target);
    if (flags.json) {
      process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
    } else {
      process.stdout.write(`rust-convert doctor: ${res.ok ? "PASS" : "FAIL"} (${res.checks.length} checks, ${res.errors.length} errors)\n`);
      for (const err of res.errors) {
        process.stdout.write(`  ERROR: ${err}\n`);
      }
    }
    if (!res.ok) {
      process.exitCode = 1;
    }
    return;
  }

  throw new Error(`Unknown command "${command}". Run "${TOOL_NAME} --help" for usage.`);
}

main().catch((err) => {
  process.stderr.write(`Error: ${err.message}\n`);
  process.exitCode = 1;
});
