import fs from "node:fs";
import path from "node:path";
import { SEVERITIES, VERDICTS } from "../constants.js";
import { readTextSafe, walkRepository } from "../utils/fs-walk.js";
import {
  DEPENDENCY_CRATE_MAP,
  LANGUAGE_SPECS,
  detectLanguageForFile,
  isTestFile,
  isUiFile,
} from "./languages.js";
import { scanFileTraps } from "./traps.js";

const LOOP_RE = /\b(?:for|while|loop)\b|\.(?:map|reduce|filter|forEach|flatMap)\s*\(/g;
const COMPUTE_RE = /\b(?:parse|tokenize|lex|encode|decode|compress|decompress|hash|digest|encrypt|decrypt|serialize|deserialize|regex|match|search|sort|rank|score|validate|format|render|stream|chunk|buffer|bytes|bytearray|Uint8Array|Buffer\.from|DataView)\b/gi;
const FUNC_RE = /(?:^\s*(?:async\s+)?def\s+\w+|^\s*(?:export\s+)?(?:async\s+)?function\s+\w+|^\s*(?:public|private|protected|internal|static)?\s*(?:async\s+)?[\w<>[\]]+\s+\w+\s*\([^;]*\)\s*\{|^\s*func\s+(?:\([^)]*\)\s*)?\w+|^\s*(?:pub\s+)?(?:async\s+)?fn\s+\w+)/gm;
const IO_GLUE_RE = /\b(?:fetch|axios|requests\.|httpx\.|router\.(?:get|post|put|delete)|@app\.(?:get|post|put|delete|route)|app\.(?:get|post|put|delete)|SELECT\s+.+\s+FROM|INSERT\s+INTO|UPDATE\s+\w+\s+SET)\b/gi;

function extractManifestDeps(rootDir, files) {
  const deps = new Map();
  const addDep = (name, source) => {
    const key = name.trim().toLowerCase().replace(/^@[^/]+\//, "");
    if (!key) {
      return;
    }
    const existing = deps.get(key) || { name: name.trim(), sources: new Set() };
    existing.sources.add(source);
    deps.set(key, existing);
  };

  for (const file of files) {
    const base = path.basename(file.relPath);
    if (base === "package.json") {
      try {
        const pkg = JSON.parse(fs.readFileSync(file.absPath, "utf8"));
        for (const section of ["dependencies", "peerDependencies"]) {
          if (pkg[section] && typeof pkg[section] === "object") {
            for (const dep of Object.keys(pkg[section])) {
              addDep(dep, file.relPath);
            }
          }
        }
      } catch {
        // Ignore malformed package.json during assessment.
      }
    } else if (base === "pyproject.toml") {
      const text = readTextSafe(file.absPath);
      if (text) {
        const depBlock = /dependencies\s*=\s*\[([\s\S]*?)\]/m.exec(text);
        if (depBlock) {
          for (const match of depBlock[1].matchAll(/["']([A-Za-z0-9_.-]+)/g)) {
            addDep(match[1], file.relPath);
          }
        }
      }
    } else if (/^requirements.*\.txt$/i.test(base)) {
      const text = readTextSafe(file.absPath);
      if (text) {
        for (const line of text.split(/\r?\n/)) {
          const cleaned = line.trim();
          if (!cleaned || cleaned.startsWith("#") || cleaned.startsWith("-")) {
            continue;
          }
          const match = /^([A-Za-z0-9_.-]+)/.exec(cleaned);
          if (match) {
            addDep(match[1], file.relPath);
          }
        }
      }
    } else if (base === "go.mod") {
      const text = readTextSafe(file.absPath);
      if (text) {
        for (const match of text.matchAll(/^\s*([a-zA-Z0-9.-]+\/[^\s]+)\s+v\d/gm)) {
          const seg = match[1].split("/").pop();
          if (seg) {
            addDep(seg, file.relPath);
          }
        }
      }
    } else if (base === "Gemfile") {
      const text = readTextSafe(file.absPath);
      if (text) {
        for (const match of text.matchAll(/^\s*gem\s+["']([^"']+)["']/gm)) {
          addDep(match[1], file.relPath);
        }
      }
    } else if (base === "composer.json") {
      try {
        const comp = JSON.parse(fs.readFileSync(file.absPath, "utf8"));
        if (comp.require && typeof comp.require === "object") {
          for (const dep of Object.keys(comp.require)) {
            if (dep === "php" || dep.startsWith("ext-")) {
              continue;
            }
            const seg = dep.split("/").pop();
            if (seg) {
              addDep(seg, file.relPath);
            }
          }
        }
      } catch {
        // Ignore malformed composer.json.
      }
    }
  }

  return [...deps.values()]
    .map((entry) => {
      const lookupKey = entry.name.toLowerCase().replace(/^@[^/]+\//, "");
      const mapped = DEPENDENCY_CRATE_MAP[lookupKey];
      return {
        name: entry.name,
        sources: [...entry.sources].sort(),
        crates: mapped ? mapped.crates : null,
        fit: mapped ? mapped.fit : "unknown",
        note: mapped
          ? mapped.note
          : "No verified 1:1 crate mapping in catalog; research primary docs before porting.",
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

function extractFileImports(content, langId) {
  const internal = [];
  const external = [];
  if (langId === "python") {
    for (const match of content.matchAll(/^\s*(?:from\s+([.\w]+)\s+import|import\s+([\w.]+))/gm)) {
      const target = match[1] || match[2];
      if (!target) {
        continue;
      }
      if (target.startsWith(".")) {
        internal.push(target);
      } else {
        external.push(target.split(".")[0]);
      }
    }
  } else if (langId === "typescript") {
    for (const match of content.matchAll(/(?:import\s+[\s\S]*?\s+from\s+|import\s+|require\s*\(\s*)["']([^"']+)["']/g)) {
      const spec = match[1];
      if (spec.startsWith(".")) {
        internal.push(spec);
      } else if (!spec.startsWith("node:")) {
        external.push(spec.startsWith("@") ? spec.split("/").slice(0, 2).join("/") : spec.split("/")[0]);
      }
    }
  } else if (langId === "go") {
    for (const match of content.matchAll(/^\s*(?:\w+\s+)?"([^"]+)"/gm)) {
      const spec = match[1];
      if (spec.includes(".")) {
        external.push(spec.split("/").pop() || spec);
      }
    }
  } else if (langId === "ruby") {
    for (const match of content.matchAll(/^\s*require(?:_relative)?\s+["']([^"']+)["']/gm)) {
      if (match[0].includes("require_relative")) {
        internal.push(match[1]);
      } else {
        external.push(match[1].split("/")[0]);
      }
    }
  }
  return { internal, external };
}

function deriveUnitId(relPath) {
  const parts = relPath.split("/");
  if (parts.length === 1) {
    return relPath;
  }
  if (["src", "lib", "app", "pkg", "internal", "packages", "services", "modules"].includes(parts[0])) {
    if (parts.length === 2) {
      return `${parts[0]}/${parts[1]}`;
    }
    if (parts[0] === "packages" && parts.length >= 4) {
      return parts.slice(0, 3).join("/");
    }
    return `${parts[0]}/${parts[1]}`;
  }
  return parts[0];
}

function computeTopologicalWaves(units) {
  const byId = new Map(units.map((u) => [u.id, u]));
  const inDegree = new Map();
  const dependents = new Map();

  for (const unit of units) {
    const validDeps = unit.internalDeps.filter((d) => d !== unit.id && byId.has(d));
    unit.internalDeps = [...new Set(validDeps)].sort();
    inDegree.set(unit.id, unit.internalDeps.length);
    for (const dep of unit.internalDeps) {
      const list = dependents.get(dep) || [];
      list.push(unit.id);
      dependents.set(dep, list);
    }
  }

  for (const unit of units) {
    unit.fanIn = (dependents.get(unit.id) || []).length;
  }

  const waveMap = new Map();
  let frontier = units.filter((u) => (inDegree.get(u.id) || 0) === 0).map((u) => u.id).sort();
  let wave = 1;

  while (frontier.length > 0) {
    const next = [];
    for (const id of frontier) {
      waveMap.set(id, wave);
      for (const dependentId of dependents.get(id) || []) {
        const remaining = (inDegree.get(dependentId) || 1) - 1;
        inDegree.set(dependentId, remaining);
        if (remaining === 0) {
          next.push(dependentId);
        }
      }
    }
    frontier = [...new Set(next)].sort();
    wave += 1;
  }

  const cyclicIds = new Set();
  for (const unit of units) {
    if (!waveMap.has(unit.id)) {
      cyclicIds.add(unit.id);
      unit.wave = wave;
      unit.inCycle = true;
    } else {
      unit.wave = waveMap.get(unit.id);
      unit.inCycle = false;
    }
  }

  return [...cyclicIds].sort();
}

function classifyUnit(unit, manifestDepsMap) {
  const trapById = new Map(unit.traps.map((t) => [t.id, t]));
  const hasDynamicCode = trapById.has("DYNAMIC-CODE");
  const hasAlreadyCompiled = trapById.has("ALREADY-COMPILED");
  const hasOrmGlue = trapById.has("ORM-CRUD-GLUE");
  const hasFfiChatter = trapById.has("FFI-CHATTER-STREAM");

  const highTraps = unit.traps.filter((t) => t.severity === SEVERITIES.HIGH || t.severity === SEVERITIES.CRITICAL);
  const blockedDeps = unit.externalDeps.filter((dep) => {
    const m = manifestDepsMap.get(dep.toLowerCase()) || DEPENDENCY_CRATE_MAP[dep.toLowerCase()];
    return m && m.fit === "none";
  });

  const uiRatio = unit.files.length > 0 ? unit.uiFiles / unit.files.length : 0;
  const spec = LANGUAGE_SPECS[unit.language];
  const reasons = [];

  if (unit.language === "rust") {
    return {
      verdict: VERDICTS.KEEP_IN_HOST,
      portabilityScore: 100,
      priority: 0,
      boundaryStrategy: "native-rust",
      reasons: ["Unit is already implemented in Rust."],
      boundaryAdvice: "No conversion required.",
    };
  }

  if (uiRatio >= 0.5 || unit.language === "ui") {
    reasons.push("UI/presentation layer (JSX/templates/DOM) belongs in the host ecosystem.");
    return {
      verdict: VERDICTS.KEEP_IN_HOST,
      portabilityScore: 10,
      priority: 0,
      boundaryStrategy: "keep-in-host",
      reasons,
      boundaryAdvice: "Keep UI in host language; extract pure compute kernels to WASM/Rust only if profiled.",
    };
  }

  if (hasDynamicCode) {
    reasons.push("Uses dynamic code execution or runtime monkeypatching (eval/exec/reflection).");
    return {
      verdict: VERDICTS.BLOCKED,
      portabilityScore: 15,
      priority: 0,
      boundaryStrategy: "refactor-before-port",
      reasons,
      boundaryAdvice: "Replace dynamic dispatch with an explicit enum/registry or keep this unit in the host language.",
    };
  }

  if (hasAlreadyCompiled && unit.computeDensity < 4.0) {
    reasons.push("Already executes compiled native kernels (Numba/Cython/PyTorch/JAX/NumPy C-ops); Rust speedup is usually negligible.");
    return {
      verdict: VERDICTS.KEEP_IN_HOST,
      portabilityScore: 25,
      priority: 10,
      boundaryStrategy: "keep-in-host",
      reasons,
      boundaryAdvice: "Benchmark first. Keep native math kernels in host; port only pure host-language pre/post-processing loops.",
    };
  }

  if (blockedDeps.length > 0 && unit.computeDensity < 3.0) {
    reasons.push(`Tightly coupled to host-only framework/runtime dependency (${blockedDeps.join(", ")}).`);
    return {
      verdict: VERDICTS.KEEP_IN_HOST,
      portabilityScore: 20,
      priority: 5,
      boundaryStrategy: "keep-in-host",
      reasons,
      boundaryAdvice: "Do not rewrite framework glue 1:1. Isolate stateless compute or protocol hot paths behind a clean service boundary.",
    };
  }

  if (hasOrmGlue && unit.computeDensity < 2.5) {
    reasons.push("I/O-bound ORM/CRUD glue spends wall time waiting on the database rather than host CPU.");
    return {
      verdict: VERDICTS.KEEP_IN_HOST,
      portabilityScore: 30,
      priority: 10,
      boundaryStrategy: "keep-in-host",
      reasons,
      boundaryAdvice: "Keep CRUD/ORM orchestration in host unless profiling shows serialization CPU saturation.",
    };
  }

  if (unit.loc < 25 && unit.computeDensity < 2.0 && !hasFfiChatter) {
    reasons.push(`Small low-compute module (${unit.loc} LOC); FFI marshalling cost would exceed runtime savings.`);
    return {
      verdict: VERDICTS.KEEP_IN_HOST,
      portabilityScore: 40,
      priority: 10,
      boundaryStrategy: "keep-in-host",
      reasons,
      boundaryAdvice: "Keep in host or fold into an enclosing hot-path service instead of creating a tiny FFI hop.",
    };
  }

  let portabilityScore = 90;
  for (const trap of unit.traps) {
    if (trap.severity === SEVERITIES.CRITICAL) portabilityScore -= 30;
    else if (trap.severity === SEVERITIES.HIGH) portabilityScore -= 10;
    else if (trap.severity === SEVERITIES.MEDIUM) portabilityScore -= 5;
    else portabilityScore -= 2;
  }
  if (unit.inCycle) {
    portabilityScore -= 12;
  }
  if (unit.directTests > 0) {
    portabilityScore += 6;
  }
  portabilityScore = Math.max(15, Math.min(98, portabilityScore));

  const priority = Math.max(
    1,
    Math.min(
      100,
      Math.round(
        portabilityScore * 0.45 +
          Math.min(unit.computeDensity * 8, 35) +
          (unit.directTests > 0 ? 12 : 0) +
          (hasFfiChatter ? 10 : 0)
      )
    )
  );

  if (hasFfiChatter || unit.computeDensity >= 3.5 || unit.inCycle) {
    if (hasFfiChatter) {
      reasons.push("Contains per-token/per-item streaming loops where fine-grained FFI crossings destroy latency.");
    }
    if (unit.computeDensity >= 3.5) {
      reasons.push(`High compute/parsing density (${unit.computeDensity.toFixed(1)} ops per 100 LOC) makes Rust CPU/RAM gains substantial.`);
    }
    if (unit.inCycle) {
      reasons.push("Part of a circular internal dependency cluster; migrate the coupled path together.");
    }
    if (highTraps.length > 0) {
      reasons.push(`Requires explicit parity fixtures for ${highTraps.map((t) => t.id).join(", ")}.`);
    }
    return {
      verdict: VERDICTS.PORT_HOT_PATH,
      portabilityScore,
      priority,
      boundaryStrategy: spec ? `full-hot-path (${spec.wholeAppMode})` : "full-hot-path",
      reasons,
      boundaryAdvice:
        "Migrate the full hot path (input -> processing -> output) behind a strangler front-door or coarse boundary. Never cross FFI per token/chunk.",
    };
  }

  reasons.push(
    `Bounded compute/data module (${unit.loc} LOC, density ${unit.computeDensity.toFixed(1)}) suitable for batched or coarse-grained FFI.`
  );
  if (highTraps.length > 0) {
    reasons.push(`Must lock oracle cases for ${highTraps.map((t) => t.id).join(", ")}.`);
  }
  return {
    verdict: VERDICTS.PORT_BATCH_FFI,
    portabilityScore,
    priority,
    boundaryStrategy: spec ? `coarse-batch-ffi (${spec.bridge})` : "coarse-batch-ffi",
    reasons,
    boundaryAdvice: `Bridge via ${spec ? spec.bridge : "C ABI"} at a coarse call boundary (batch arrays/requests, never per-item inside hot loops) and benchmark including bridge cost.`,
  };
}

/**
 * Analyze a polyglot repository to classify every module honestly into
 * port-hot-path, port-batch-ffi, keep-in-host, or blocked, with FFI economics and parity traps.
 */
export function assessRepository(rootDir, options = {}) {
  const started = Date.now();
  const root = path.resolve(rootDir);
  const allFiles = walkRepository(root, options);
  const manifestDeps = extractManifestDeps(root, allFiles);
  const manifestDepsMap = new Map(manifestDeps.map((d) => [d.name.toLowerCase(), d]));

  const unitBuckets = new Map();
  const testFileContents = [];
  const languageCounts = new Map();
  let sourceFileCount = 0;
  let testFileCount = 0;
  let uiFileCount = 0;
  let totalLoc = 0;

  const fileToUnit = new Map();

  for (const file of allFiles) {
    const langId = detectLanguageForFile(file.relPath);
    if (!langId) {
      continue;
    }

    const content = readTextSafe(file.absPath);
    if (content === null) {
      continue;
    }

    if (langId !== "ui" && isTestFile(file.relPath, langId)) {
      testFileCount += 1;
      testFileContents.push({ relPath: file.relPath, content });
      continue;
    }

    const ui = isUiFile(file.relPath, langId, content);
    if (ui) {
      uiFileCount += 1;
    }

    sourceFileCount += 1;
    const lines = content.split(/\r?\n/);
    const loc = lines.filter((l) => l.trim().length > 0).length;
    totalLoc += loc;

    if (langId !== "ui") {
      languageCounts.set(langId, (languageCounts.get(langId) || 0) + 1);
    }

    const unitId = deriveUnitId(file.relPath);
    fileToUnit.set(file.relPath, unitId);

    let bucket = unitBuckets.get(unitId);
    if (!bucket) {
      bucket = {
        id: unitId,
        langVotes: new Map(),
        files: [],
        loc: 0,
        functions: 0,
        loops: 0,
        computeHits: 0,
        ioGlueHits: 0,
        uiFiles: 0,
        trapsById: new Map(),
        rawInternalImports: [],
        externalDeps: new Set(),
      };
      unitBuckets.set(unitId, bucket);
    }

    bucket.files.push(file.relPath);
    bucket.langVotes.set(langId, (bucket.langVotes.get(langId) || 0) + loc);
    bucket.loc += loc;
    if (ui) {
      bucket.uiFiles += 1;
    }

    if (langId !== "ui" && langId !== "rust") {
      bucket.loops += (content.match(LOOP_RE) || []).length;
      bucket.computeHits += (content.match(COMPUTE_RE) || []).length;
      bucket.functions += (content.match(FUNC_RE) || []).length;
      bucket.ioGlueHits += (content.match(IO_GLUE_RE) || []).length;

      const traps = scanFileTraps(content, langId, file.relPath);
      for (const trap of traps) {
        const existing = bucket.trapsById.get(trap.id);
        if (!existing) {
          bucket.trapsById.set(trap.id, { ...trap, samples: [...trap.samples] });
        } else {
          existing.count += trap.count;
          for (const sample of trap.samples) {
            if (existing.samples.length < 3 && !existing.samples.includes(sample)) {
              existing.samples.push(sample);
            }
          }
        }
      }

      const imports = extractFileImports(content, langId);
      for (const relImp of imports.internal) {
        bucket.rawInternalImports.push({ from: file.relPath, spec: relImp });
      }
      for (const extDep of imports.external) {
        bucket.externalDeps.add(extDep);
      }
    }
  }

  // Resolve internal unit-to-unit dependencies.
  const units = [];
  for (const bucket of unitBuckets.values()) {
    let dominantLang = "unknown";
    let maxLoc = -1;
    for (const [lang, count] of bucket.langVotes.entries()) {
      if (count > maxLoc) {
        maxLoc = count;
        dominantLang = lang;
      }
    }

    const internalDeps = new Set();
    for (const imp of bucket.rawInternalImports) {
      const fromDir = path.posix.dirname(imp.from);
      const cleaned = imp.spec.replace(/^\.+/, (dots) => "../".repeat(Math.max(0, dots.length - 1))).replace(/\./g, "/");
      const candidatePath = path.posix.normalize(path.posix.join(fromDir, imp.spec.startsWith(".") && imp.spec.includes("/") ? imp.spec : cleaned));
      for (const [knownFile, targetUnit] of fileToUnit.entries()) {
        const stem = knownFile.replace(/\.[^/.]+$/, "");
        if (targetUnit !== bucket.id && (knownFile === candidatePath || stem === candidatePath || stem.startsWith(`${candidatePath}/`))) {
          internalDeps.add(targetUnit);
        }
      }
    }

    // Count test files referencing this unit's basename or folder.
    const unitTail = bucket.id.split("/").pop().replace(/\.[^/.]+$/, "");
    let directTests = 0;
    if (unitTail.length >= 2) {
      const refRe = new RegExp(`\\b${unitTail.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`);
      for (const tf of testFileContents) {
        if (refRe.test(tf.content) || tf.relPath.includes(unitTail)) {
          directTests += 1;
        }
      }
    }

    const computeDensity = bucket.loc > 0
      ? Number((((bucket.loops * 1.8 + bucket.computeHits * 0.7) / bucket.loc) * 100).toFixed(2))
      : 0;

    const traps = [...bucket.trapsById.values()].sort((a, b) => b.count - a.count || a.id.localeCompare(b.id));

    units.push({
      id: bucket.id,
      language: dominantLang,
      files: bucket.files.sort(),
      loc: bucket.loc,
      functions: bucket.functions,
      uiFiles: bucket.uiFiles,
      computeDensity,
      ioGlueHits: bucket.ioGlueHits,
      directTests,
      internalDeps: [...internalDeps].sort(),
      externalDeps: [...bucket.externalDeps].sort(),
      traps,
      wave: 1,
      fanIn: 0,
      inCycle: false,
    });
  }

  const cycles = computeTopologicalWaves(units);

  for (const unit of units) {
    const decision = classifyUnit(unit, manifestDepsMap);
    Object.assign(unit, decision);
  }

  units.sort((a, b) => a.wave - b.wave || b.priority - a.priority || a.id.localeCompare(b.id));

  const counts = {
    portHotPath: units.filter((u) => u.verdict === VERDICTS.PORT_HOT_PATH).length,
    portBatchFfi: units.filter((u) => u.verdict === VERDICTS.PORT_BATCH_FFI).length,
    keepInHost: units.filter((u) => u.verdict === VERDICTS.KEEP_IN_HOST).length,
    blocked: units.filter((u) => u.verdict === VERDICTS.BLOCKED).length,
  };

  const portableUnits = units
    .filter((u) => u.verdict === VERDICTS.PORT_HOT_PATH || u.verdict === VERDICTS.PORT_BATCH_FFI)
    .sort((a, b) => a.wave - b.wave || b.priority - a.priority);

  const detectedLanguages = [...languageCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([lang, fileCount]) => ({ language: lang, files: fileCount }));

  const nonRustUnits = units.filter((u) => u.language !== "rust");
  let recommendation;
  if (units.length === 0) {
    recommendation = "empty";
  } else if (nonRustUnits.length === 0) {
    recommendation = "already-rust";
  } else if (counts.portHotPath === 0 && counts.portBatchFfi === 0) {
    recommendation = "do-not-convert";
  } else if (counts.portHotPath > 0 && counts.keepInHost === 0 && counts.blocked === 0) {
    recommendation = "full-hot-path-migration";
  } else {
    recommendation = "selective-migration";
  }

  const trapSummary = new Map();
  for (const unit of units) {
    for (const trap of unit.traps) {
      const agg = trapSummary.get(trap.id) || {
        id: trap.id,
        title: trap.title,
        severity: trap.severity,
        category: trap.category,
        occurrences: 0,
        units: [],
      };
      agg.occurrences += trap.count;
      agg.units.push(unit.id);
      trapSummary.set(trap.id, agg);
    }
  }

  return {
    schema: "rust-convert/assess@1",
    target: root,
    elapsedMs: Date.now() - started,
    recommendation,
    languages: detectedLanguages,
    summary: {
      sourceFiles: sourceFileCount,
      testFiles: testFileCount,
      uiFiles: uiFileCount,
      totalLoc,
      units: units.length,
      ...counts,
      cyclicUnits: cycles.length,
    },
    startHere: portableUnits.slice(0, 5).map((u) => u.id),
    cycles,
    traps: [...trapSummary.values()].sort((a, b) => b.occurrences - a.occurrences),
    dependencies: manifestDeps,
    units,
  };
}
