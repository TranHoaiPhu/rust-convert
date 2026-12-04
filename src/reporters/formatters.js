import { VERSION } from "../constants.js";

export function formatAssessTerminal(report) {
  const lines = [
    `rust-convert assess v${VERSION}`,
    `Target: ${report.target}`,
    `Recommendation: ${report.recommendation} (${report.elapsedMs}ms)`,
    `Languages: ${report.languages.map((l) => `${l.language}(${l.files})`).join(", ") || "none detected"}`,
    `Units: ${report.summary.units} total | port-hot-path: ${report.summary.portHotPath} | port-batch-ffi: ${report.summary.portBatchFfi} | keep-in-host: ${report.summary.keepInHost} | blocked: ${report.summary.blocked}`,
    `Files: ${report.summary.sourceFiles} source, ${report.summary.testFiles} test, ${report.summary.uiFiles} UI | ${report.summary.totalLoc} LOC`,
  ];

  if (report.warnings && report.warnings.length > 0) {
    for (const w of report.warnings) {
      lines.push(`WARNING: ${w}`);
    }
  }
  if (report.startHere.length > 0) {
    lines.push(`Start here: ${report.startHere.join(", ")}`);
  }
  if (report.cycles.length > 0) {
    lines.push(`Dependency cycles (co-migrate as one boundary): ${report.cycles.join(", ")}`);
  }

  lines.push("", "Unit Verdicts:");
  if (report.units.length === 0) {
    lines.push("  (no source units detected)");
  } else {
    for (const u of report.units) {
      lines.push(
        `  [${u.verdict.toUpperCase()}] wave=${u.wave} ${u.id} (${u.language}, ${u.loc} LOC, density=${u.computeDensity}, score=${u.portabilityScore}/100, tests=${u.directTests})`
      );
      lines.push(`    Strategy: ${u.boundaryStrategy}`);
      lines.push(`    Why:      ${u.reasons.join(" ")}`);
      lines.push(`    Boundary: ${u.boundaryAdvice}`);
      if (u.traps.length > 0) {
        const trapList = u.traps.map((t) => `${t.id}(${t.count})`).join(", ");
        lines.push(`    Traps:    ${trapList}`);
      }
    }
  }

  if (report.traps.length > 0) {
    lines.push("", "Detected Rules & Parity Traps:");
    for (const trap of report.traps) {
      lines.push(`  [${trap.severity.toUpperCase()}] ${trap.id} (${trap.occurrences} hit(s)) - ${trap.title}`);
    }
  }

  if (report.dependencies.length > 0) {
    lines.push("", "Dependencies:");
    for (const dep of report.dependencies) {
      lines.push(`  [${dep.fit.toUpperCase()}] ${dep.name} -> ${dep.crates || "research required"} (${dep.note})`);
    }
  }

  return `${lines.join("\n")}\n`;
}

export function formatPlanMarkdown(plan) {
  const lines = [
    "# Rust Migration Plan",
    "",
    `- **Target:** \`${plan.target}\``,
    `- **Overall Verdict:** \`${plan.recommendation}\``,
    `- **Strategy:** \`${plan.strategy.mode}\` - ${plan.strategy.summary}`,
    `- **Cutover Pattern:** ${plan.strategy.cutoverPattern}`,
    `- **Units:** ${plan.summary.units} total (\`${plan.summary.portHotPath}\` port-hot-path, \`${plan.summary.portBatchFfi}\` port-batch-ffi, \`${plan.summary.keepInHost}\` keep-in-host, \`${plan.summary.blocked}\` blocked)`,
    "",
    "## Pre-Migration Gates (Mandatory)",
    "",
    ...plan.preMigrationChecklist.map((item) => `- [ ] ${item}`),
    "",
  ];

  lines.push("## Convertible Units (By Dependency Wave)", "");
  if (plan.waves.length === 0) {
    lines.push("_No units recommended for Rust conversion. Review the Keep-in-Host and Blocked ledgers below._", "");
  } else {
    for (const wave of plan.waves) {
      lines.push(`### Wave ${wave.wave}`, "");
      lines.push("| Unit | Language | Verdict | LOC | Score | Boundary Strategy | Key Traps |");
      lines.push("| --- | --- | --- | ---: | ---: | --- | --- |");
      for (const u of wave.units) {
        const traps = u.traps.length > 0 ? u.traps.map((t) => `\`${t.id}\``).join(", ") : "none";
        lines.push(
          `| \`${u.id}\` | ${u.language} | \`${u.verdict}\` | ${u.loc} | ${u.portabilityScore}/100 | ${u.boundaryStrategy} | ${traps} |`
        );
      }
      lines.push("");
      for (const u of wave.units) {
        lines.push(`- **\`${u.id}\`**: ${u.boundaryAdvice}`);
      }
      lines.push("");
    }
  }

  lines.push("## Keep in Host Language (Do NOT Convert)", "");
  if (plan.keepInHost.length === 0) {
    lines.push("_None._", "");
  } else {
    lines.push("| Unit | Language | LOC | Reason |");
    lines.push("| --- | --- | ---: | --- |");
    for (const u of plan.keepInHost) {
      lines.push(`| \`${u.id}\` | ${u.language} | ${u.loc} | ${u.reasons.join(" ")} |`);
    }
    lines.push("");
  }

  lines.push("## Blocked Units (Requires Refactor or Waiver)", "");
  if (plan.blocked.length === 0) {
    lines.push("_None._", "");
  } else {
    for (const u of plan.blocked) {
      lines.push(`- **\`${u.id}\`** (${u.language}, ${u.loc} LOC): ${u.reasons.join(" ")} - ${u.advice}`);
    }
    lines.push("");
  }

  lines.push(
    "## 3-Loop Differential Verification Architecture",
    "",
    `1. **Loop 1 - Inner Sandbox (<1s):** ${plan.threeLoopVerification.loop1InnerSandbox}`,
    `2. **Loop 2 - Outer Shadow Traffic (Redacted):** ${plan.threeLoopVerification.loop2OuterShadow}`,
    `3. **Loop 3 - Memory Ledger:** ${plan.threeLoopVerification.loop3MemoryLedger}`,
    ""
  );

  if (plan.dependencies.length > 0) {
    lines.push("## Dependency Substitution Matrix", "");
    lines.push("| Dependency | Fit | Rust Crate / Strategy | Note |");
    lines.push("| --- | --- | --- | --- |");
    for (const dep of plan.dependencies) {
      lines.push(`| \`${dep.name}\` | \`${dep.fit}\` | ${dep.crates || "_research needed_"} | ${dep.note} |`);
    }
    lines.push("");
  }

  return `${lines.join("\n")}\n`;
}

export function formatGuardTerminal(report) {
  const lines = [
    `rust-convert guard verify v${VERSION}`,
    `Target: ${report.target}`,
    `Status: ${report.ok ? "PASS" : "FAIL"} (${report.violations.length} violation(s))`,
    `Checked: ${report.checkedTestFiles} test file(s), ${report.checkedFixtures} golden fixture(s)`,
  ];
  if (report.lockPath) {
    lines.push(`Baseline: ${report.lockPath}`);
  }
  if (report.violations.length > 0) {
    lines.push("", "Violations:");
    for (const v of report.violations) {
      lines.push(`  [${v.severity.toUpperCase()}] ${v.id} ${v.file}`);
      lines.push(`    Detail: ${v.detail}`);
      lines.push(`    Fix:    ${v.fix}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

export function formatOracleTerminal(report) {
  const lines = [
    `rust-convert oracle (${report.mode}${report.redacted ? ", REDACTED" : ""}) v${VERSION}`,
    `Result: ${report.ok ? "PASS" : "FAIL"} | Parity: ${report.matchedCases}/${report.totalCases} (${report.parityPct}%)`,
    `Timing: baseline median=${report.timing.baselineMedianMs}ms (total ${report.timing.baselineTotalMs}ms) | candidate median=${report.timing.candidateMedianMs}ms (total ${report.timing.candidateTotalMs}ms)${report.timing.speedupRatio ? ` | ratio=${report.timing.speedupRatio}x` : ""}`,
  ];

  if (report.distinctDifferences.length > 0) {
    lines.push("", "Distinct Difference Clusters (fix largest first):");
    for (const cluster of report.distinctDifferences) {
      lines.push(
        `  [${cluster.count}x] ${cluster.channel} :: ${cluster.diffClass} @ ${cluster.location}`
      );
      if (cluster.hint) {
        lines.push(`    Hint:  ${cluster.hint}`);
      }
      lines.push(`    Cases: ${cluster.sampleCases.join(", ")}`);
    }
  }

  if (report.mismatches.length > 0) {
    lines.push("", `Fingerprint Samples (${Math.min(report.mismatches.length, 10)} of ${report.mismatches.length}):`);
    for (const m of report.mismatches.slice(0, 10)) {
      const byteInfo = m.firstDiffByte >= 0
        ? `first_diff=byte ${m.firstDiffByte} (base=${m.baselineLen}B [${m.baselineSha256}] vs cand=${m.candidateLen}B [${m.candidateSha256}])`
        : m.hint;
      lines.push(`  - ${m.caseId} [${m.channel}] ${m.diffClass}: ${byteInfo}`);
    }
  }

  return `${lines.join("\n")}\n`;
}
