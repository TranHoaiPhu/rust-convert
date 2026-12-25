/**
 * Zero-dependency polyglot Rust migration triage, FFI-boundary analyzer,
 * anti-test-weakening guard, 3-loop differential oracle, and stdio MCP server.
 *
 * @example
 * ```ts
 * import { assessRepository, verifyGuard } from "@tranhoaiphu/rust-convert";
 * const report = assessRepository(".");
 * console.log(report.recommendation, report.summary);
 * ```
 *
 * @module
 */
export { assessRepository } from "./analyzer/assess.js";
export { DEPENDENCY_CRATE_MAP, LANGUAGE_SPECS, detectLanguageForFile } from "./analyzer/languages.js";
export { TRAP_RULES, scanFileTraps } from "./analyzer/traps.js";
export { buildMigrationPlan } from "./planner/migration-plan.js";
export { getGuardLockPath, lockGuard, verifyGuard } from "./guard/integrity-guard.js";
export {
  classifyByteDiff,
  loadCasesJsonl,
  runCliOracle,
  runCliOracleAsync,
  runHttpOracle,
  splitCommand,
} from "./oracle/diff-oracle.js";
export { addMemoryRule, formatMemoryForHook, listMemoryRules, removeMemoryRule } from "./memory/ledger.js";
export {
  MCP_TOOLS,
  SUPPORTED_PROTOCOL_VERSIONS,
  handleMcpRequest,
  startMcpServer,
} from "./mcp/server.js";
export { HARNESS_TARGETS, installSkills, listBundledSkills } from "./installer/harnesses.js";
export { validatePluginRepository } from "./validator/plugin-check.js";
export {
  formatAssessTerminal,
  formatGuardTerminal,
  formatOracleTerminal,
  formatPlanMarkdown,
} from "./reporters/formatters.js";
export { TOOL_NAME, VERSION } from "./constants.js";
