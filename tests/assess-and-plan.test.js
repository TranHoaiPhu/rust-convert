import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { assessRepository } from "../src/analyzer/assess.js";
import { VERDICTS } from "../src/constants.js";
import { buildMigrationPlan } from "../src/planner/migration-plan.js";
import { formatAssessTerminal, formatPlanMarkdown } from "../src/reporters/formatters.js";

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

test("assessRepository separates hot-path, batch-ffi, keep-in-host, and blocked units honestly", () => {
  const dir = makeTempDir("rc-assess-");
  try {
    writeFiles(dir, {
      "pyproject.toml": `[project]\nname = "demo"\ndependencies = ["fastapi>=0.115", "django>=5.0", "torch>=2.4", "pydantic>=2.9"]\n`,
      "package.json": JSON.stringify({ name: "demo-web", dependencies: { react: "^19.0.0", express: "^4.21.0" } }),
      "src/stream_router/parser.py": [
        "import json",
        "def process_sse_stream(stream, bucket):",
        "    out = []",
        "    for token in stream:",
        "        idx = (-7 // 2) + (bucket % 3)",
        "        rounded = round(2.5)",
        "        payload = json.dumps({'token': token, 'idx': idx, 'r': rounded})",
        "        for ch in payload:",
        "            if ch == '{':",
        "                out.append(ch)",
        "    return out",
        ...Array.from({ length: 35 }, (_, i) => `def parse_step_${i}(buf):\n    return buf.strip()`),
      ].join("\n"),
      "src/codec/encoder.py": [
        "import json",
        "def encode_clean(items):",
        "    result = []",
        "    for row in items:",
        "        encoded = json.dumps(row, ensure_ascii=False)",
        "        result.append(encoded)",
        "    return result",
        ...Array.from({ length: 28 }, (_, i) => `def helper_${i}(x):\n    return x + ${i}`),
      ].join("\n"),
      "src/embeddings/scorer.py": [
        "import torch",
        "from numba import njit",
        "@njit",
        "def score_matrix(a, b):",
        "    return torch.matmul(a, b)",
        ...Array.from({ length: 25 }, (_, i) => `CONST_${i} = ${i}`),
      ].join("\n"),
      "src/db/models.py": [
        "from django.db import models",
        "class Account(models.Model):",
        "    name = models.CharField(max_length=120)",
        ...Array.from({ length: 25 }, (_, i) => `    field_${i} = models.IntegerField(default=${i})`),
      ].join("\n"),
      "src/plugins/loader.py": [
        "import importlib",
        "def load_plugin(code, name):",
        "    mod = importlib.import_module(name)",
        "    exec(code, mod.__dict__)",
        "    return mod",
      ].join("\n"),
      "web/components/Dashboard.tsx": [
        "import React, { useState } from 'react';",
        "export function Dashboard() {",
        "  const [open, setOpen] = useState(false);",
        "  return <div onClick={() => setOpen(!open)}>Dashboard</div>;",
        "}",
      ].join("\n"),
      "src/text_idx/offsets.ts": [
        "export function scanOffsets(input: string): number[] {",
        "  const hits: number[] = [];",
        "  for (let i = 0; i < input.length; i++) {",
        "    if (input.charCodeAt(i) > 127) hits.push(i);",
        "  }",
        "  return hits;",
        "}",
        ...Array.from({ length: 24 }, (_, i) => `export function tok_${i}(s: string) { return s.slice(0, ${i + 1}); }`),
      ].join("\n"),
      "tests/test_stream_router.py": "def test_stream():\n    assert 1 == 1\n",
    });

    const report = assessRepository(dir);
    assert.equal(report.recommendation, "selective-migration");

    const byId = new Map(report.units.map((u) => [u.id, u]));
    assert.equal(byId.get("src/stream_router")?.verdict, VERDICTS.PORT_HOT_PATH);
    assert.equal(byId.get("src/embeddings")?.verdict, VERDICTS.KEEP_IN_HOST);
    assert.equal(byId.get("src/db")?.verdict, VERDICTS.KEEP_IN_HOST);
    assert.equal(byId.get("web")?.verdict, VERDICTS.KEEP_IN_HOST);
    assert.equal(byId.get("src/plugins")?.verdict, VERDICTS.BLOCKED);
    assert.ok(
      [VERDICTS.PORT_BATCH_FFI, VERDICTS.PORT_HOT_PATH].includes(byId.get("src/text_idx")?.verdict)
    );

    const streamTraps = new Set(byId.get("src/stream_router").traps.map((t) => t.id));
    assert.ok(streamTraps.has("PY-JSON-ASCII"));
    assert.ok(streamTraps.has("PY-FLOOR-DIV"));
    assert.ok(streamTraps.has("PY-BANKER-ROUND"));
    assert.ok(streamTraps.has("FFI-CHATTER-STREAM"));

    // ensure_ascii=False must suppress PY-JSON-ASCII false positive
    const codecTraps = new Set(byId.get("src/codec").traps.map((t) => t.id));
    assert.equal(codecTraps.has("PY-JSON-ASCII"), false);

    const tsTraps = new Set(byId.get("src/text_idx").traps.map((t) => t.id));
    assert.ok(tsTraps.has("JS-UTF16-INDEX"));

    const plan = buildMigrationPlan(dir, { assessment: report });
    assert.equal(plan.strategy.mode, "strangler-hot-path");
    assert.ok(plan.waves.length >= 1);
    assert.ok(plan.keepInHost.some((u) => u.id === "src/embeddings"));
    assert.ok(plan.keepInHost.some((u) => u.id === "src/db"));
    assert.ok(plan.blocked.some((u) => u.id === "src/plugins"));

    const terminal = formatAssessTerminal(report);
    assert.match(terminal, /PORT-HOT-PATH/);
    assert.match(terminal, /KEEP-IN-HOST/);
    assert.match(terminal, /BLOCKED/);

    const md = formatPlanMarkdown(plan);
    assert.match(md, /## Keep in Host Language \(Do NOT Convert\)/);
    assert.match(md, /## 3-Loop Differential Verification Architecture/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("assessRepository recommends do-not-convert for pure UI/ORM repo and already-rust for Rust repo", () => {
  const uiDir = makeTempDir("rc-ui-only-");
  const rsDir = makeTempDir("rc-rust-only-");
  try {
    writeFiles(uiDir, {
      "components/App.tsx": "import React from 'react';\nexport const App = () => <main>Hello</main>;\n",
      "styles/app.css": "body { margin: 0; }\n",
    });
    const uiReport = assessRepository(uiDir);
    assert.equal(uiReport.recommendation, "do-not-convert");
    const uiPlan = buildMigrationPlan(uiDir, { assessment: uiReport });
    assert.equal(uiPlan.strategy.mode, "do-not-convert");
    assert.equal(uiPlan.waves.length, 0);

    writeFiles(rsDir, {
      "src/main.rs": "fn main() { println!(\"hello\"); }\n",
    });
    const rsReport = assessRepository(rsDir);
    assert.equal(rsReport.recommendation, "already-rust");
  } finally {
    fs.rmSync(uiDir, { recursive: true, force: true });
    fs.rmSync(rsDir, { recursive: true, force: true });
  }
});

test("assessRepository detects circular internal dependencies and orders acyclic waves", () => {
  const dir = makeTempDir("rc-waves-");
  try {
    writeFiles(dir, {
      "src/leaf/math.ts": Array.from({ length: 30 }, (_, i) => `export function f${i}(n: number) { let s = 0; for (let k = 0; k < n; k++) s += k; return s + ${i}; }`).join("\n"),
      "src/caller/use.ts": `import { f0 } from "../leaf/math";\n` + Array.from({ length: 30 }, (_, i) => `export function g${i}(n: number) { return f0(n) + ${i}; }`).join("\n"),
      "src/cyc_a/a.ts": `import { bFn } from "../cyc_b/b";\nexport function aFn(n: number) { let s = 0; for (let i = 0; i < n; i++) s += i; return bFn(s); }\n` + Array.from({ length: 24 }, (_, i) => `export const A${i} = ${i};`).join("\n"),
      "src/cyc_b/b.ts": `import { aFn } from "../cyc_a/a";\nexport function bFn(n: number) { let s = 0; for (let i = 0; i < n; i++) s += i; return aFn(s); }\n` + Array.from({ length: 24 }, (_, i) => `export const B${i} = ${i};`).join("\n"),
    });

    const report = assessRepository(dir);
    const byId = new Map(report.units.map((u) => [u.id, u]));
    assert.ok(byId.get("src/leaf").wave < byId.get("src/caller").wave);
    assert.deepEqual(report.cycles, ["src/cyc_a", "src/cyc_b"]);
    assert.equal(byId.get("src/cyc_a").verdict, VERDICTS.PORT_HOT_PATH);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("trap scanner avoids false positives on regex.exec(), assess/assert identifiers, and test fixture dirs", () => {
  const dir = makeTempDir("rc-fp-");
  try {
    writeFiles(dir, {
      "src/parser/clean.js": [
        "const RE = /([a-z]+)/g;",
        "export function assessInput(text) {",
        "  const out = [];",
        "  let m;",
        "  while ((m = RE.exec(text)) !== null) {",
        "    out.push(m[1]);",
        "  }",
        "  return out;",
        "}",
        ...Array.from({ length: 24 }, (_, i) => `export function assertHelper${i}(x) { return x + ${i}; }`),
      ].join("\n"),
      "tests/fixtures/Sample.java": "public class Sample { public int add(int a, int b) { return a + b; } }\n",
    });

    const report = assessRepository(dir);
    const byId = new Map(report.units.map((u) => [u.id, u]));
    assert.equal(byId.has("tests"), false, "tests/fixtures/ should be classified as test files, not migration units");
    const parserUnit = byId.get("src/parser");
    assert.ok(parserUnit);
    const trapIds = new Set(parserUnit.traps.map((t) => t.id));
    assert.equal(trapIds.has("DYNAMIC-CODE"), false, "RE.exec() must not trigger DYNAMIC-CODE");
    assert.equal(trapIds.has("FFI-CHATTER-STREAM"), false, "assess/assert identifiers must not trigger FFI-CHATTER-STREAM");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
