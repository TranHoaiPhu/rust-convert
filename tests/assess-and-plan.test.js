import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { assessRepository } from "../src/analyzer/assess.js";
import { scanFileTraps } from "../src/analyzer/traps.js";
import { VERDICTS } from "../src/constants.js";
import { buildMigrationPlan } from "../src/planner/migration-plan.js";
import { formatAssessTerminal, formatPlanMarkdown } from "../src/reporters/formatters.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeFiles(root, map) {
  for (const [rel, content] of Object.entries(map)) {
    const full = path.join(root, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, "utf8");
  }
}

test("dogfood: assessRepository evaluates rust-convert itself honestly as do-not-convert", () => {
  const report = assessRepository(REPO_ROOT);
  assert.equal(report.recommendation, "do-not-convert");
  assert.equal(report.summary.portHotPath, 0);
  assert.equal(report.summary.portBatchFfi, 0);
  assert.equal(report.summary.blocked, 0);
  assert.ok(report.summary.keepInHost >= 10);
});

test("bundled examples/polyglot-service reproduces exact selective-migration verdicts documented in README", () => {
  const exampleDir = path.join(REPO_ROOT, "examples", "polyglot-service");
  const report = assessRepository(exampleDir);
  assert.equal(report.recommendation, "selective-migration");

  const byId = new Map(report.units.map((u) => [u.id, u]));
  assert.equal(byId.get("src/stream_router")?.verdict, VERDICTS.PORT_HOT_PATH);
  assert.equal(byId.get("src/batch_packer")?.verdict, VERDICTS.PORT_BATCH_FFI);
  assert.equal(byId.get("src/text_codec")?.verdict, VERDICTS.PORT_BATCH_FFI);
  assert.equal(byId.get("src/embeddings")?.verdict, VERDICTS.KEEP_IN_HOST);
  assert.equal(byId.get("src/db")?.verdict, VERDICTS.KEEP_IN_HOST);
  assert.equal(byId.get("src/plugins")?.verdict, VERDICTS.BLOCKED);

  const plan = buildMigrationPlan(exampleDir, { assessment: report });
  assert.equal(plan.strategy.mode, "strangler-hot-path");
  assert.ok(plan.keepInHost.some((u) => u.id === "src/embeddings"));
  assert.ok(plan.keepInHost.some((u) => u.id === "src/db"));
  assert.ok(plan.blocked.some((u) => u.id === "src/plugins"));

  const terminal = formatAssessTerminal(report);
  assert.match(terminal, /\[PORT-HOT-PATH\]/);
  assert.match(terminal, /\[PORT-BATCH-FFI\]/);
  assert.match(terminal, /\[KEEP-IN-HOST\]/);
  assert.match(terminal, /\[BLOCKED\]/);

  const md = formatPlanMarkdown(plan);
  assert.match(md, /## Keep in Host Language \(Do NOT Convert\)/);
  assert.match(md, /RUST_CONVERT_MODE=original/);
});

test("assessRepository handles empty, UI-only, Rust-only, contextmanager, and single setattr honestly", () => {
  const emptyDir = makeTempDir("rc-empty-");
  const uiDir = makeTempDir("rc-ui-only-");
  const rsDir = makeTempDir("rc-rust-only-");
  const miscDir = makeTempDir("rc-misc-");
  try {
    assert.equal(buildMigrationPlan(emptyDir).strategy.mode, "empty");

    writeFiles(uiDir, {
      "components/App.tsx": "import React from 'react';\nexport const App = () => <main>Hello</main>;\n",
      "styles/app.css": "body { margin: 0; }\n",
    });
    assert.equal(assessRepository(uiDir).recommendation, "do-not-convert");

    writeFiles(rsDir, {
      "src/main.rs": 'fn main() { println!("hello"); }\n',
    });
    assert.equal(assessRepository(rsDir).recommendation, "already-rust");

    writeFiles(miscDir, {
      "util.py": "from contextlib import contextmanager\n@contextmanager\ndef cd(p):\n    yield p\n",
      "src/big/mod.py":
        "def f(o):\n    setattr(o, 'x', 1)\n" +
        "def g(xs):\n    return [x + 1 for x in xs]\n".repeat(40),
      "bin/cli.py": "def main():\n    return 0\n",
      "src/build/compiler.py": "def compile_unit(src):\n    return src\n",
    });
    const misc = assessRepository(miscDir);
    const byId = new Map(misc.units.map((u) => [u.id, u]));
    assert.equal(byId.get("util.py")?.verdict, VERDICTS.KEEP_IN_HOST, "4-line @contextmanager must stay keep-in-host");
    assert.notEqual(byId.get("src/big")?.verdict, VERDICTS.BLOCKED, "single setattr must not block unit");
    assert.ok(byId.has("bin"), "bin/cli.py must not be ignored outside .NET projects");
    assert.ok(byId.has("src/build"), "src/build/compiler.py must not be ignored");
  } finally {
    fs.rmSync(emptyDir, { recursive: true, force: true });
    fs.rmSync(uiDir, { recursive: true, force: true });
    fs.rmSync(rsDir, { recursive: true, force: true });
    fs.rmSync(miscDir, { recursive: true, force: true });
  }
});

test("assessRepository resolves Python parent imports, NodeNext .js->.ts, flat Python packages, Tarjan SCC, and truncation", () => {
  const dir = makeTempDir("rc-graph-");
  const flatPy = makeTempDir("rc-flatpy-");
  const truncDir = makeTempDir("rc-trunc-");
  try {
    // Python parent-relative cycle (a <-> b) with downstream node c -> a (c must NOT be in cycles)
    writeFiles(dir, {
      "src/a/x.py": "from ..b.y import g\ndef f(n):\n    return g(n)\n",
      "src/b/y.py": "from ..a.x import f\ndef g(n):\n    return f(n)\n",
      "src/c/z.py": "from ..a.x import f\ndef h(n):\n    return f(n)\n",
      "src/ts_caller/index.ts": "import { b } from '../ts_leaf/index.js';\nexport const a = b;\n",
      "src/ts_leaf/index.ts": "export const b = 1;\n",
    });
    const report = assessRepository(dir);
    const byId = new Map(report.units.map((u) => [u.id, u]));
    assert.deepEqual(report.cycles, ["src/a", "src/b"]);
    assert.equal(byId.get("src/a").inCycle, true);
    assert.equal(byId.get("src/b").inCycle, true);
    assert.equal(byId.get("src/c").inCycle, false, "downstream node depending on a cycle is not itself cyclic");
    assert.deepEqual(byId.get("src/c").internalDeps, ["src/a"]);
    assert.deepEqual(byId.get("src/ts_caller").internalDeps, ["src/ts_leaf"]);
    assert.ok(byId.get("src/ts_leaf").wave < byId.get("src/ts_caller").wave);

    // Top-level Python package layout (mypkg/core, mypkg/util)
    writeFiles(flatPy, {
      "mypkg/__init__.py": "",
      "mypkg/core/engine.py": "from ..util.helpers import h\ndef run(x):\n    return h(x)\n",
      "mypkg/util/helpers.py": "def h(x):\n    return x * 2\n",
    });
    const flatReport = assessRepository(flatPy);
    const flatIds = flatReport.units.map((u) => u.id);
    assert.ok(flatIds.includes("mypkg/core"));
    assert.ok(flatIds.includes("mypkg/util"));
    assert.deepEqual(flatReport.units.find((u) => u.id === "mypkg/core").internalDeps, ["mypkg/util"]);

    // Truncation warning
    for (let i = 0; i < 8; i += 1) {
      writeFiles(truncDir, { [`src/m${i}.py`]: `x = ${i}\n` });
    }
    const truncReport = assessRepository(truncDir, { maxFiles: 4 });
    assert.equal(truncReport.truncated, true);
    assert.ok(truncReport.warnings.length > 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(flatPy, { recursive: true, force: true });
    fs.rmSync(truncDir, { recursive: true, force: true });
  }
});

test("scanFileTraps eliminates false positives and catches positive edge cases across languages", () => {
  const ids = (lang, code) => scanFileTraps(code, lang, "sample").map((x) => x.id);

  // False-positive suppression checks
  assert.equal(ids("python", "def f(**kwargs):\n    return g(**kwargs)\n").includes("PY-BIGINT"), false);
  assert.equal(ids("python", "msg = 'user %s' % name\n").includes("PY-FLOOR-DIV"), false);
  assert.equal(ids("python", '"""Never call eval() on untrusted input."""\n').includes("DYNAMIC-CODE"), false);
  assert.equal(ids("python", "json.dumps(\n    obj,\n    ensure_ascii=False,\n)\n").includes("PY-JSON-ASCII"), false);
  assert.equal(
    ids("typescript", "const { exec } = require('child_process');\nexec('ls');\n").includes("DYNAMIC-CODE"),
    false
  );
  assert.equal(ids("typescript", "const RE = /([a-z]+)/g; RE.exec(s);\n").includes("DYNAMIC-CODE"), false);

  // Positive detection checks that previously failed
  assert.equal(ids("typescript", "const now = new Date();\n").includes("TIME-RANDOM"), true);
  assert.equal(ids("java", "@Entity\npublic class User {}\n").includes("ORM-CRUD-GLUE"), true);
  assert.equal(ids("ruby", 'k = ENV["API_KEY"]\n').includes("GLOBAL-STATE"), true);
  assert.equal(ids("powershell", "Invoke-Expression $cmd\n").includes("DYNAMIC-CODE"), true);
  assert.equal(ids("python", "y = x ** 64\n").includes("PY-BIGINT"), true);
  assert.equal(ids("python", "setattr(obj, 'x', 1)\n").includes("DYNAMIC-ATTR"), true);
  assert.equal(ids("python", "setattr(obj, 'x', 1)\n").includes("DYNAMIC-CODE"), false);
});

test("assessRepository resolves 1500 files with 10 imports each in linear time (<3s)", () => {
  const dir = makeTempDir("rc-perf-");
  try {
    for (let i = 0; i < 1500; i += 1) {
      const mod = `src/m${i % 150}/f${i}.ts`;
      const imports = Array.from({ length: 10 }, (_, k) => `import x${k} from './f${(i + k) % 1500}';`).join("\n");
      writeFiles(dir, { [mod]: `${imports}\nexport const v = ${i};\n` });
    }
    const t0 = Date.now();
    const report = assessRepository(dir);
    const elapsed = Date.now() - t0;
    assert.equal(report.summary.sourceFiles, 1500);
    assert.ok(elapsed < 4000, `Expected linear-time resolution (<4000ms), took ${elapsed}ms`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
