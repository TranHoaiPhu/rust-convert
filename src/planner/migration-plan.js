/**
 * Wave-ordered Rust migration planner generating Keep-in-Host ledgers,
 * crate substitution matrices, and kill-switch rollout plans.
 *
 * @module
 */
import { VERDICTS } from "../constants.js";
import { assessRepository } from "../analyzer/assess.js";

/**
 * Build a phased, architecture-first Rust migration plan from a repository assessment.
 * Explicitly separates convertible units from keep-in-host and blocked units.
 */
export function buildMigrationPlan(rootDir, options = {}) {
  const assessment = options.assessment || assessRepository(rootDir, options);

  const convertUnits = assessment.units.filter(
    (u) => u.verdict === VERDICTS.PORT_HOT_PATH || u.verdict === VERDICTS.PORT_BATCH_FFI
  );
  const keepUnits = assessment.units.filter((u) => u.verdict === VERDICTS.KEEP_IN_HOST);
  const blockedUnits = assessment.units.filter((u) => u.verdict === VERDICTS.BLOCKED);

  const waveBuckets = new Map();
  for (const unit of convertUnits) {
    const list = waveBuckets.get(unit.wave) || [];
    list.push(unit);
    waveBuckets.set(unit.wave, list);
  }

  const waves = [...waveBuckets.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([waveNumber, units]) => ({
      wave: waveNumber,
      units: units.map((u) => ({
        id: u.id,
        language: u.language,
        verdict: u.verdict,
        loc: u.loc,
        priority: u.priority,
        portabilityScore: u.portabilityScore,
        boundaryStrategy: u.boundaryStrategy,
        boundaryAdvice: u.boundaryAdvice,
        directTests: u.directTests,
        traps: u.traps.map((t) => ({ id: t.id, severity: t.severity, samples: t.samples })),
      })),
    }));

  const highRiskDeps = assessment.dependencies.filter((d) => d.fit === "none" || d.fit === "unknown");
  const hasHotPath = convertUnits.some((u) => u.verdict === VERDICTS.PORT_HOT_PATH);
  const hasFfiChatter = convertUnits.some((u) => u.traps.some((t) => t.id === "FFI-CHATTER-STREAM"));

  let strategy;
  if (assessment.recommendation === "empty") {
    strategy = {
      mode: "empty",
      summary: "No supported source files were found in the target directory.",
      cutoverPattern: "none",
    };
  } else if (assessment.recommendation === "already-rust") {
    strategy = {
      mode: "already-rust",
      summary: "Repository is already native Rust.",
      cutoverPattern: "none",
    };
  } else if (assessment.recommendation === "do-not-convert") {
    strategy = {
      mode: "do-not-convert",
      summary:
        "Do NOT convert this repository to Rust. Every detected unit is UI, orchestration/ORM glue, low-compute code, already-compiled native code, or blocked by dynamic runtime behavior.",
      cutoverPattern: "none",
    };
  } else if (hasHotPath || hasFfiChatter) {
    strategy = {
      mode: "strangler-hot-path",
      summary:
        "Migrate the cohesive hot path behind a Rust front-door or coarse boundary rather than bridging individual inner-loop functions across FFI.",
      cutoverPattern:
        "1) Lock oracle tests & golden fixtures (`guard lock`), 2) Run differential oracle with `--redact` byte-fingerprints, 3) Gate kill-switch (`RUST_CONVERT_MODE=original`) and zero-downtime cutover.",
    };
  } else {
    strategy = {
      mode: "coarse-batch-ffi",
      summary:
        "Port isolated compute units in dependency waves behind coarse-grained or batched FFI bindings, keeping UI/ORM/framework layers in the host language.",
      cutoverPattern:
        "1) Lock existing tests (`guard lock`), 2) Record differential oracle cases, 3) Benchmark including FFI overhead, 4) Enable unit behind `RUST_CONVERT_MODE=original` rollback switch.",
    };
  }

  const preMigrationChecklist = [
    "Confirm scope with the user: explicitly approve which units migrate and which stay in the host language.",
    "Run `npx rust-convert guard lock .` BEFORE writing Rust or touching any tests so assertion weakening is blocked automatically.",
    "Build a deterministic golden corpus (including Unicode/emoji, negative division, rounding, null/empty, and error paths) and run `npx rust-convert oracle`.",
    "Benchmark host baseline under realistic load so every Rust unit proves end-to-end speedup (FFI cost included).",
  ];

  if (assessment.cycles.length > 0) {
    preMigrationChecklist.push(
      `Resolve or co-migrate cyclic dependency cluster (${assessment.cycles.join(", ")}) as one Rust boundary instead of cyclic FFI calls.`
    );
  }
  if (highRiskDeps.length > 0) {
    preMigrationChecklist.push(
      `Settle crate substitutions or host boundaries for ${highRiskDeps.length} unmapped/host-only dependency(ies): ${highRiskDeps.slice(0, 6).map((d) => d.name).join(", ")}.`
    );
  }

  return {
    schema: "rust-convert/plan@1",
    target: assessment.target,
    recommendation: assessment.recommendation,
    truncated: assessment.truncated,
    warnings: assessment.warnings,
    strategy,
    summary: assessment.summary,
    waves,
    keepInHost: keepUnits.map((u) => ({
      id: u.id,
      language: u.language,
      loc: u.loc,
      reasons: u.reasons,
      advice: u.boundaryAdvice,
    })),
    blocked: blockedUnits.map((u) => ({
      id: u.id,
      language: u.language,
      loc: u.loc,
      reasons: u.reasons,
      traps: u.traps.map((t) => ({ id: t.id, samples: t.samples })),
      advice: u.boundaryAdvice,
    })),
    dependencies: assessment.dependencies,
    traps: assessment.traps,
    preMigrationChecklist,
    threeLoopVerification: {
      loop1InnerSandbox:
        "Run deterministic local differential oracle (`npx rust-convert oracle`) per failing case cluster; fix the largest mismatch cluster first.",
      loop2OuterShadow:
        "Run shadow traffic (`--http --redact`) comparing baseline vs candidate without exposing raw payloads; log only byte offset, length, salted hashes, and trap class.",
      loop3MemoryLedger:
        "Persist every review correction and production parity bug with `npx rust-convert memory add` so future sessions inherit permanent rules and tests.",
    },
  };
}
