/**
 * Polyglot Rust portability analyzer: classifies units into `port-hot-path`,
 * `port-batch-ffi`, `keep-in-host`, or `blocked` with FFI-boundary and semantic trap evidence.
 *
 * @module
 */
import fs from "node:fs";
import path from "node:path";
import { SEVERITIES, VERDICTS } from "../constants.js";
import { readTextSafe, walkRepositoryWithMeta } from "../utils/fs-walk.js";
import { stripCodeNoise } from "../utils/lexer.js";
import {
  DEPENDENCY_CRATE_MAP,
  LANGUAGE_SPECS,
  detectLanguageForFile,
  isTestFile,
  isUiFile,
} from "./languages.js";
import { scanFileTraps } from "./traps.js";

const LOOP_RE = /\b(?:for|while|loop)\b/g;

/**
 * Genuine host-language CPU/numeric/binary/parsing compute primitives (excludes common CLI/CRUD
 * identifiers and already-native OpenSSL/hashlib wrapper property names like `sha256:`).
 */
const COMPUTE_PRIMITIVE_RE =
  /(?:>>>|<<|>>|\^=|\|=|&=|\b(?:Uint8Array|Uint16Array|Uint32Array|Int32Array|Float32Array|Float64Array|DataView|ArrayBuffer|bytearray|memoryview|struct\.(?:pack|unpack)|crc32|tokenize|lexer|parse_frame|decode_varint|charCodeAt|codePointAt|encode_utf16)\b|(?:\b(?:math|Math)\.(?:sin|cos|tan|exp|log|sqrt|pow|atan2|hypot)\s*\())/g;

const PY_FLOOR_COMPUTE_RE = /[^/:]\/\/[^=]/g;

const FUNC_RE =
  /(?:^\s*(?:async\s+)?def\s+\w+|^\s*(?:export\s+)?(?:async\s+)?function\s+\w+|^\s*(?:public|private|protected|internal|static)?\s*(?:async\s+)?[\w<>[\]]+\s+\w+\s*\([^;]*\)\s*\{|^\s*func\s+(?:\([^)]*\)\s*)?\w+|^\s*(?:pub\s+)?(?:async\s+)?fn\s+\w+)/gm;

/**
 * I/O, CLI orchestration, filesystem, subprocess, and plugin-glue signals that indicate
 * work dominated by syscalls/IPC rather than host CPU computation.
 */
const IO_ORCHESTRATION_RE =
  /\b(?:fs\.(?:readFileSync|writeFileSync|readdirSync|statSync|mkdirSync|copyFileSync|existsSync|rmSync|openSync|readSync|closeSync)|spawnSync|spawn|execFile|process\.argv|process\.stdout|process\.stderr|os\.tmpdir|os\.homedir|registerTool|registerCommand|fetch\s*\(|axios\.|requests\.|httpx\.|router\.(?:get|post|put|delete)|@app\.(?:get|post|put|delete|route)|app\.(?:get|post|put|delete)|SELECT\s+.+\s+FROM|INSERT\s+INTO|UPDATE\s+\w+\s+SET)\b/g;

function extractManifestDeps(files) {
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
        internal.push({ spec: target, langId });
      } else {
        external.push(target.split(".")[0]);
      }
    }
  } else if (langId === "typescript") {
    for (const match of content.matchAll(/(?:import\s+[\s\S]*?\s+from\s+|import\s+|require\s*\(\s*)["']([^"']+)["']/g)) {
      const spec = match[1];
      if (spec.startsWith(".")) {
        internal.push({ spec, langId });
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
        internal.push({ spec: match[1], langId });
      } else {
        external.push(match[1].split("/")[0]);
      }
    }
  }
  return { internal, external };
}

/**
 * Identify top-level package roots (e.g. Python `mypkg/core`, `mypkg/util` when `mypkg` holds subpackages)
 * so flat-layout Python repositories keep wave granularity instead of collapsing into one unit.
 */
function detectTopLevelPackageRoots(files) {
  const subdirsPerTop = new Map();
  const hasInitPy = new Set();

  for (const file of files) {
    const parts = file.relPath.split("/");
    if (parts.length >= 2 && parts[1] === "__init__.py") {
      hasInitPy.add(parts[0]);
    }
    if (parts.length >= 3) {
      const lang = detectLanguageForFile(file.relPath);
      if (lang && lang !== "ui" && !isTestFile(file.relPath, lang)) {
        const set = subdirsPerTop.get(parts[0]) || new Set();
        set.add(parts[1]);
        subdirsPerTop.set(parts[0], set);
      }
    }
  }

  const roots = new Set(["src", "lib", "app", "pkg", "internal", "packages", "services", "modules"]);
  for (const [topDir, subs] of subdirsPerTop.entries()) {
    if (hasInitPy.has(topDir) || subs.size >= 2) {
      roots.add(topDir);
    }
  }
  return roots;
}

function deriveUnitId(relPath, packageRoots) {
  const parts = relPath.split("/");
  if (parts.length === 1) {
    return relPath;
  }
  if (packageRoots.has(parts[0])) {
    if (parts[0] === "packages" && parts.length >= 4) {
      return parts.slice(0, 3).join("/");
    }
    return `${parts[0]}/${parts[1]}`;
  }
  return parts[0];
}

function buildStemIndex(fileToUnit) {
  const index = new Map();
  const add = (key, unitId) => {
    if (!index.has(key)) {
      index.set(key, unitId);
    }
  };
  for (const [relPath, unitId] of fileToUnit.entries()) {
    add(relPath, unitId);
    const stem = relPath.replace(/\.[^/.]+$/, "");
    add(stem, unitId);
    const base = path.posix.basename(stem);
    if (base === "index" || base === "__init__") {
      add(path.posix.dirname(relPath), unitId);
    }
    // Support NodeNext ESM imports like `./foo.js` -> `foo.ts`
    if (/\.[cm]?tsx?$/.test(relPath)) {
      add(`${stem}.js`, unitId);
      add(`${stem}.mjs`, unitId);
      add(`${stem}.cjs`, unitId);
    }
  }
  return index;
}

function resolveImportCandidate(fromRelPath, spec, langId) {
  const fromDir = path.posix.dirname(fromRelPath);
  if (langId === "python") {
    const dotMatch = /^\.+/.exec(spec);
    const dotCount = dotMatch ? dotMatch[0].length : 0;
    const remainder = spec.slice(dotCount).replace(/\./g, "/");
    const up = dotCount > 1 ? "../".repeat(dotCount - 1) : "./";
    return path.posix.normalize(path.posix.join(fromDir, `${up}${remainder}`));
  }
  const normalized = path.posix.normalize(path.posix.join(fromDir, spec));
  return normalized.replace(/\.[cm]?js$/, "");
}

/**
 * Compute strongly connected components (Tarjan's algorithm) and topological waves.
 * Only nodes inside an SCC of size > 1 (or self-loop) are marked cyclic; downstream nodes
 * that merely depend on a cycle are NOT falsely labeled cyclic.
 */
function computeTopologicalWavesAndCycles(units) {
  const byId = new Map(units.map((u) => [u.id, u]));
  const adj = new Map();
  const dependents = new Map();

  for (const unit of units) {
    const validDeps = [...new Set(unit.internalDeps.filter((d) => d !== unit.id && byId.has(d)))].sort();
    unit.internalDeps = validDeps;
    adj.set(unit.id, validDeps);
    for (const dep of validDeps) {
      const list = dependents.get(dep) || [];
      list.push(unit.id);
      dependents.set(dep, list);
    }
  }

  for (const unit of units) {
    unit.fanIn = (dependents.get(unit.id) || []).length;
  }

  // Tarjan SCC
  let nextIndex = 0;
  const indices = new Map();
  const lowlink = new Map();
  const onStack = new Set();
  const stack = [];
  const sccs = [];

  function strongConnect(v) {
    indices.set(v, nextIndex);
    lowlink.set(v, nextIndex);
    nextIndex += 1;
    stack.push(v);
    onStack.add(v);

    for (const w of adj.get(v) || []) {
      if (!indices.has(w)) {
        strongConnect(w);
        lowlink.set(v, Math.min(lowlink.get(v), lowlink.get(w)));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v), indices.get(w)));
      }
    }

    if (lowlink.get(v) === indices.get(v)) {
      const comp = [];
      while (true) {
        const w = stack.pop();
        onStack.delete(w);
        comp.push(w);
        if (w === v) {
          break;
        }
      }
      sccs.push(comp);
    }
  }

  for (const unit of units) {
    if (!indices.has(unit.id)) {
      strongConnect(unit.id);
    }
  }

  const nodeToScc = new Map();
  const cyclicIds = new Set();
  sccs.forEach((comp, sccId) => {
    for (const id of comp) {
      nodeToScc.set(id, sccId);
      if (comp.length > 1) {
        cyclicIds.add(id);
      }
    }
  });

  // Compute DAG wave level over condensed SCC graph: wave(u) = 1 + max(wave(dep)) for cross-SCC deps.
  const sccDeps = new Map();
  for (let i = 0; i < sccs.length; i += 1) {
    sccDeps.set(i, new Set());
  }
  for (const unit of units) {
    const srcScc = nodeToScc.get(unit.id);
    for (const dep of unit.internalDeps) {
      const dstScc = nodeToScc.get(dep);
      if (srcScc !== dstScc) {
        sccDeps.get(srcScc).add(dstScc);
      }
    }
  }

  const sccWave = new Map();
  function resolveSccWave(sccId) {
    if (sccWave.has(sccId)) {
      return sccWave.get(sccId);
    }
    let maxDep = 0;
    for (const depScc of sccDeps.get(sccId) || []) {
      maxDep = Math.max(maxDep, resolveSccWave(depScc));
    }
    const w = maxDep + 1;
    sccWave.set(sccId, w);
    return w;
  }

  for (const unit of units) {
    unit.wave = resolveSccWave(nodeToScc.get(unit.id));
    unit.inCycle = cyclicIds.has(unit.id);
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
    reasons.push("Uses dynamic code execution or runtime evaluation (eval/exec/new Function/importlib).");
    return {
      verdict: VERDICTS.BLOCKED,
      portabilityScore: 15,
      priority: 0,
      boundaryStrategy: "refactor-before-port",
      reasons,
      boundaryAdvice: "Replace dynamic dispatch with an explicit enum/registry or keep this unit in the host language.",
    };
  }

  if (hasAlreadyCompiled && unit.computeDensity < 5.0) {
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

  if (blockedDeps.length > 0 && unit.computeDensity < 4.0) {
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

  if (hasOrmGlue && unit.computeDensity < 3.5) {
    reasons.push("I/O-bound ORM/CRUD glue waits on the database rather than host CPU.");
    return {
      verdict: VERDICTS.KEEP_IN_HOST,
      portabilityScore: 30,
      priority: 10,
      boundaryStrategy: "keep-in-host",
      reasons,
      boundaryAdvice: "Keep CRUD/ORM orchestration in host unless profiling shows serialization CPU saturation.",
    };
  }

  // CLI / filesystem / subprocess / plugin orchestration glue has poor Rust ROI without heavy compute.
  if (unit.ioOrchestrationHits >= 3 && unit.ioOrchestrationHits >= unit.computePrimitives * 2) {
    reasons.push(
      `I/O and orchestration glue (${unit.ioOrchestrationHits} FS/process/plugin calls, ${unit.computePrimitives} compute primitive(s)); wall time is dominated by syscalls and host glue.`
    );
    return {
      verdict: VERDICTS.KEEP_IN_HOST,
      portabilityScore: 35,
      priority: 10,
      boundaryStrategy: "keep-in-host",
      reasons,
      boundaryAdvice: "Keep orchestration/CLI glue in the host language unless a profiler proves CPU saturation.",
    };
  }

  // Minimum measurable compute floor: never recommend porting constants, tiny helpers, or plain text formatters.
  const hasRealStreamingHotPath = hasFfiChatter && unit.loc >= 25 && unit.loops >= 2;
  const hasRealCompute = unit.loc >= 25 && unit.loops >= 2 && unit.computePrimitives >= 2 && unit.computeDensity >= 3.0;
  const hasBatchCompute = unit.loc >= 30 && unit.loops >= 1 && unit.computePrimitives >= 2 && unit.computeDensity >= 2.0;

  if (!hasRealStreamingHotPath && !hasRealCompute && !hasBatchCompute) {
    reasons.push(
      `No measurable CPU-bound compute (${unit.loc} LOC, ${unit.loops} loop(s), ${unit.computePrimitives} compute primitive(s), density ${unit.computeDensity}); FFI/rewrite overhead outweighs benefit.`
    );
    return {
      verdict: VERDICTS.KEEP_IN_HOST,
      portabilityScore: 40,
      priority: 10,
      boundaryStrategy: "keep-in-host",
      reasons,
      boundaryAdvice: "Keep in host language. Profile under a realistic workload before proposing a Rust port.",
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
          Math.min(unit.computeDensity * 7, 35) +
          (unit.directTests > 0 ? 12 : 0) +
          (hasRealStreamingHotPath ? 10 : 0)
      )
    )
  );

  if (hasRealStreamingHotPath || unit.inCycle || (unit.loc >= 120 && unit.computeDensity >= 10.0)) {
    if (hasRealStreamingHotPath) {
      reasons.push("Contains per-token/per-item streaming loops where fine-grained FFI crossings degrade throughput and TTFT.");
    }
    if (unit.computeDensity >= 6.0) {
      reasons.push(`High compute/parsing density (${unit.computeDensity.toFixed(1)} per 100 LOC) makes Rust CPU/RAM gains substantial.`);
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
        "Migrate the cohesive hot path (input -> processing -> output) behind a strangler front-door or coarse boundary. Never cross FFI per token/chunk.",
    };
  }

  reasons.push(
    `Bounded compute module (${unit.loc} LOC, ${unit.loops} loops, ${unit.computePrimitives} compute primitives, density ${unit.computeDensity.toFixed(1)}) suitable for batched or coarse-grained FFI.`
  );
  if (highTraps.length > 0) {
    reasons.push(`Lock oracle cases for ${highTraps.map((t) => t.id).join(", ")}.`);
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
  const { files: allFiles, truncated, maxFiles } = walkRepositoryWithMeta(root, options);
  const warnings = [];
  if (truncated) {
    warnings.push(`File walk hit maxFiles limit (${maxFiles}); assessment is partial. Pass a narrower directory or raise maxFiles.`);
  }

  const manifestDeps = extractManifestDeps(allFiles);
  const manifestDepsMap = new Map(manifestDeps.map((d) => [d.name.toLowerCase(), d]));
  const packageRoots = detectTopLevelPackageRoots(allFiles);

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

    const unitId = deriveUnitId(file.relPath, packageRoots);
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
        computePrimitives: 0,
        ioOrchestrationHits: 0,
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
      const codeOnly = stripCodeNoise(content, langId, { stripStrings: true });
      bucket.loops += (codeOnly.match(LOOP_RE) || []).length;
      bucket.computePrimitives += (codeOnly.match(COMPUTE_PRIMITIVE_RE) || []).length;
      if (langId === "python") {
        bucket.computePrimitives += (codeOnly.match(PY_FLOOR_COMPUTE_RE) || []).length;
      }
      bucket.functions += (codeOnly.match(FUNC_RE) || []).length;
      bucket.ioOrchestrationHits += (codeOnly.match(IO_ORCHESTRATION_RE) || []).length;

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
        bucket.rawInternalImports.push({ from: file.relPath, spec: relImp.spec, langId: relImp.langId });
      }
      for (const extDep of imports.external) {
        bucket.externalDeps.add(extDep);
      }
    }
  }

  // Build O(1) lookup index from file paths / stems to owning units.
  const stemIndex = buildStemIndex(fileToUnit);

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
      const candidate = resolveImportCandidate(imp.from, imp.spec, imp.langId);
      const targetUnit =
        stemIndex.get(candidate) ||
        stemIndex.get(`${candidate}/index`) ||
        stemIndex.get(`${candidate}/__init__`);
      if (targetUnit && targetUnit !== bucket.id) {
        internalDeps.add(targetUnit);
      }
    }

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
      ? Number((((bucket.loops * 1.5 + bucket.computePrimitives * 2.2) / bucket.loc) * 100).toFixed(2))
      : 0;

    const traps = [...bucket.trapsById.values()].sort((a, b) => b.count - a.count || a.id.localeCompare(b.id));

    units.push({
      id: bucket.id,
      language: dominantLang,
      files: bucket.files.sort(),
      loc: bucket.loc,
      functions: bucket.functions,
      loops: bucket.loops,
      computePrimitives: bucket.computePrimitives,
      ioOrchestrationHits: bucket.ioOrchestrationHits,
      uiFiles: bucket.uiFiles,
      computeDensity,
      directTests,
      internalDeps: [...internalDeps].sort(),
      externalDeps: [...bucket.externalDeps].sort(),
      traps,
      wave: 1,
      fanIn: 0,
      inCycle: false,
    });
  }

  const cycles = computeTopologicalWavesAndCycles(units);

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
    truncated,
    warnings,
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
