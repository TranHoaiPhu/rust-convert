import fs from "node:fs";
import path from "node:path";
import { MEMORY_FILE, RULES_MD_FILE, STATE_DIR } from "../constants.js";

export function getMemoryJsonPath(rootDir) {
  return path.join(path.resolve(rootDir), STATE_DIR, MEMORY_FILE);
}

export function getRulesMarkdownPath(rootDir) {
  return path.join(path.resolve(rootDir), STATE_DIR, RULES_MD_FILE);
}

function readLedger(rootDir) {
  const filePath = getMemoryJsonPath(rootDir);
  if (!fs.existsSync(filePath)) {
    return { schema: "rust-convert/memory@1", rules: [] };
  }
  const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
  return {
    schema: parsed.schema || "rust-convert/memory@1",
    rules: Array.isArray(parsed.rules) ? parsed.rules : [],
  };
}

function renderRulesMarkdown(rules) {
  const lines = [
    "# Rust Convert Memory Rules (Loop 3)",
    "",
    "Permanent migration invariants captured from human PR reviews, shadow diffs, and parity audits.",
    "Every coding agent session must uphold these rules and never relax tests that enforce them.",
    "",
  ];
  if (rules.length === 0) {
    lines.push("_No rules recorded yet._", "");
    return lines.join("\n");
  }
  for (const item of rules) {
    const meta = [item.category, item.trap].filter(Boolean).join(" / ");
    lines.push(`- **${item.id}**${meta ? ` [${meta}]` : ""}: ${item.rule}`);
    if (item.evidence) {
      lines.push(`  - Evidence: ${item.evidence}`);
    }
  }
  lines.push("");
  return lines.join("\n");
}

function writeLedger(rootDir, ledger) {
  const jsonPath = getMemoryJsonPath(rootDir);
  const mdPath = getRulesMarkdownPath(rootDir);
  fs.mkdirSync(path.dirname(jsonPath), { recursive: true });
  fs.writeFileSync(jsonPath, `${JSON.stringify(ledger, null, 2)}\n`, "utf8");
  fs.writeFileSync(mdPath, renderRulesMarkdown(ledger.rules), "utf8");
  return { jsonPath, mdPath };
}

export function listMemoryRules(rootDir) {
  return readLedger(rootDir).rules;
}

/**
 * Append a permanent Loop-3 engineering rule, deduplicating exact text matches.
 */
export function addMemoryRule(rootDir, entry) {
  const ruleText = String(entry?.rule || "").trim();
  if (!ruleText) {
    throw new Error("Rule text is required (--rule \"...\").");
  }

  const ledger = readLedger(rootDir);
  const normalized = ruleText.toLowerCase().replace(/\s+/g, " ");
  const existing = ledger.rules.find(
    (r) => r.rule.toLowerCase().replace(/\s+/g, " ") === normalized
  );
  if (existing) {
    return { added: false, entry: existing, total: ledger.rules.length };
  }

  let maxNum = 0;
  for (const r of ledger.rules) {
    const m = /^MEM-(\d+)$/.exec(r.id);
    if (m) {
      maxNum = Math.max(maxNum, Number(m[1]));
    }
  }

  const record = {
    id: `MEM-${String(maxNum + 1).padStart(3, "0")}`,
    rule: ruleText,
    category: entry.category ? String(entry.category).trim() : "parity",
    trap: entry.trap ? String(entry.trap).trim() : null,
    evidence: entry.evidence ? String(entry.evidence).trim() : null,
    createdAt: new Date().toISOString(),
  };

  ledger.rules.push(record);
  const paths = writeLedger(rootDir, ledger);
  return { added: true, entry: record, total: ledger.rules.length, ...paths };
}

export function removeMemoryRule(rootDir, id) {
  const ledger = readLedger(rootDir);
  const before = ledger.rules.length;
  ledger.rules = ledger.rules.filter((r) => r.id !== id);
  if (ledger.rules.length === before) {
    return { removed: false, total: before };
  }
  const paths = writeLedger(rootDir, ledger);
  return { removed: true, total: ledger.rules.length, ...paths };
}

export function formatMemoryForHook(rootDir, limit = 8) {
  const rules = listMemoryRules(rootDir);
  if (rules.length === 0) {
    return "";
  }
  const shown = rules.slice(-limit).map((r) => `[${r.id}] ${r.rule}`);
  return `Active repo migration rules (${rules.length} total in .rust-convert/RULES.md): ${shown.join(" | ")}`;
}
