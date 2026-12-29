import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import rustConvertPiExtension from "../extensions/pi-rust-convert.js";
import { VERSION } from "../src/constants.js";
import { installSkills, listBundledSkills } from "../src/installer/harnesses.js";
import { validatePluginRepository } from "../src/validator/plugin-check.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI_BIN = path.join(REPO_ROOT, "bin", "rust-convert.js");

test("validatePluginRepository passes on rust-convert repo and catches manifest drift", () => {
  const res = validatePluginRepository(REPO_ROOT);
  assert.equal(res.ok, true, `Validation errors: ${res.errors.join("; ")}`);
  assert.equal(res.name, "rust-convert");
  assert.ok(res.checks.includes("manifest:package.json"));
  assert.ok(res.checks.includes("manifest:plugin.json"));
  assert.ok(res.checks.includes("manifest:.claude-plugin/plugin.json"));
  assert.ok(res.checks.includes("manifest:.codex-plugin/plugin.json"));
  assert.ok(res.checks.includes("manifest:.cursor-plugin/plugin.json"));
  assert.ok(res.checks.includes("manifest:gemini-extension.json"));
  assert.ok(res.checks.includes("marketplace:.claude-plugin/marketplace.json"));
  assert.ok(res.checks.includes("marketplace:.agents/plugins/marketplace.json"));
  assert.ok(res.checks.includes("pi:extensions:./extensions/pi-rust-convert.js"));
  assert.ok(res.checks.includes("claude-directory:plugins/rust-convert"));

  const badDir = fs.mkdtempSync(path.join(os.tmpdir(), "rc-bad-plugin-"));
  try {
    fs.writeFileSync(path.join(badDir, "package.json"), JSON.stringify({ name: "demo", version: "1.0.0" }));
    fs.writeFileSync(path.join(badDir, "plugin.json"), JSON.stringify({ name: "demo", version: "9.9.9", logo: "missing.svg" }));
    fs.writeFileSync(
      path.join(badDir, "server.json"),
      JSON.stringify({ name: "io.github.demo/demo", version: "1.0.0", description: "x".repeat(105) })
    );
    fs.writeFileSync(
      path.join(badDir, "jsr.json"),
      JSON.stringify({ name: "@demo/demo", version: "1.0.0", exports: { ".": "./src/missing.js" } })
    );
    fs.mkdirSync(path.join(badDir, ".github", "workflows"), { recursive: true });
    fs.writeFileSync(
      path.join(badDir, ".github", "workflows", "release.yml"),
      'on:\n  push:\n    tags:\n      - "v*"\n'
    );
    const badRes = validatePluginRepository(badDir);
    assert.equal(badRes.ok, false);
    assert.ok(badRes.errors.some((e) => e.includes("version")));
    assert.ok(badRes.errors.some((e) => e.includes("missing.svg")));
    assert.ok(badRes.errors.some((e) => e.includes("server.json") && e.includes("100")));
    assert.ok(badRes.errors.some((e) => e.includes("jsr.json") && e.includes("missing.js")));
    assert.ok(badRes.errors.some((e) => e.includes("release.yml") && e.includes("v*.*.*")));
  } finally {
    fs.rmSync(badDir, { recursive: true, force: true });
  }
});

test("Pi extension registers tools/commands, signals isError on gate/oracle failure, and blocks silent relock", async () => {
  const tools = new Map();
  const commands = new Map();
  const notifications = [];

  const mockPi = {
    registerTool(def) {
      tools.set(def.name, def);
    },
    registerCommand(name, def) {
      commands.set(name, def);
    },
  };

  rustConvertPiExtension(mockPi);

  assert.deepEqual(
    [...tools.keys()].sort(),
    [
      "rust_convert_assess",
      "rust_convert_guard",
      "rust_convert_memory",
      "rust_convert_oracle",
      "rust_convert_plan",
    ]
  );
  assert.deepEqual(
    [...commands.keys()].sort(),
    ["rust-convert-assess", "rust-convert-guard", "rust-convert-plan"]
  );

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rc-pi-"));
  try {
    fs.mkdirSync(path.join(tmp, "tests"), { recursive: true });
    fs.writeFileSync(path.join(tmp, "tests", "a.rs"), "#[test]\nfn t(){ assert_eq!(f(1), 2); }\n", "utf8");
    const casesPath = path.join(tmp, "cases.jsonl");
    fs.writeFileSync(casesPath, '{"id":"c1","args":[]}\n', "utf8");

    const ctx = {
      cwd: tmp,
      ui: {
        notify(msg, level) {
          notifications.push({ msg, level });
        },
      },
    };

    const assessRes = await tools.get("rust_convert_assess").execute("t1", {}, null, null, ctx);
    assert.match(assessRes.content[0].text, /rust-convert assess/);

    const planRes = await tools.get("rust_convert_plan").execute("t2", {}, null, null, ctx);
    assert.match(planRes.content[0].text, /# Rust Migration Plan/);

    const lockRes = await tools.get("rust_convert_guard").execute("t3", { action: "lock" }, null, null, ctx);
    assert.match(lockRes.content[0].text, /Locked guard baseline/);

    // Non-interactive silent relock must be refused with isError: true
    const relockRes = await tools.get("rust_convert_guard").execute("t3b", { action: "lock" }, null, null, ctx);
    assert.equal(relockRes.isError, true);

    const verifyOk = await tools.get("rust_convert_guard").execute("t4", { action: "verify" }, null, null, ctx);
    assert.equal(verifyOk.isError, false);

    // Weaken test and verify Pi tool returns isError: true
    fs.writeFileSync(path.join(tmp, "tests", "a.rs"), "#[test]\nfn t(){ assert!(f(1).is_ok()); }\n", "utf8");
    const verifyFail = await tools.get("rust_convert_guard").execute("t4b", { action: "verify" }, null, null, ctx);
    assert.equal(verifyFail.isError, true);

    // Oracle tool streams progress and returns isError: true on mismatch
    const updates = [];
    const oracleFail = await tools.get("rust_convert_oracle").execute(
      "t4c",
      {
        baseline: `"${process.execPath}" -e "process.stdout.write('A')"`,
        candidate: `"${process.execPath}" -e "process.stdout.write('B')"`,
        casesPath: "cases.jsonl",
      },
      null,
      (u) => updates.push(u),
      ctx
    );
    assert.equal(oracleFail.isError, true);
    assert.equal(updates.length, 1);

    const memAdd = await tools.get("rust_convert_memory").execute("t5", { action: "add", rule: "Keep UI in TS" }, null, null, ctx);
    assert.match(memAdd.content[0].text, /MEM-001/);

    const memList = await tools.get("rust_convert_memory").execute("t6", { action: "list" }, null, null, ctx);
    assert.match(memList.content[0].text, /Keep UI in TS/);

    await commands.get("rust-convert-assess").handler("", ctx);
    await commands.get("rust-convert-plan").handler("", ctx);
    await commands.get("rust-convert-guard").handler("", ctx);
    assert.equal(notifications.length, 3);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("installSkills copies all bundled skills and rejects prototype-chain agent keys and bad scopes", () => {
  const skills = listBundledSkills(REPO_ROOT);
  assert.equal(skills.length, 6);

  assert.throws(() => installSkills({ agents: ["constructor"] }), /Unknown agent harness/);
  assert.throws(() => installSkills({ agents: ["claude"], scope: "global" }), /Invalid scope/);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rc-install-"));
  try {
    const dry = installSkills({ agents: ["claude", "cursor"], scope: "project", cwd: tmp, dryRun: true });
    assert.equal(dry.actions.length, 12);
    assert.equal(fs.existsSync(path.join(tmp, ".claude")), false);

    const real = installSkills({ agents: ["claude", "cursor", "pi", "copilot"], scope: "project", cwd: tmp });
    assert.equal(real.actions.length, 24);
    assert.ok(fs.existsSync(path.join(tmp, ".claude", "skills", "rust-convert-assess", "SKILL.md")));
    assert.ok(fs.existsSync(path.join(tmp, ".cursor", "skills", "rust-convert-guard", "SKILL.md")));
    assert.ok(fs.existsSync(path.join(tmp, ".pi", "skills", "rust-convert-oracle", "SKILL.md")));
    assert.ok(fs.existsSync(path.join(tmp, ".github", "skills", "rust-convert-cutover", "SKILL.md")));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("CLI binary runs assess, plan, guard, doctor, install --list, and rejects invalid flag values", () => {
  const runCli = (...args) =>
    spawnSync(process.execPath, [CLI_BIN, ...args], { encoding: "utf8", windowsHide: true });

  assert.equal(runCli("--version").stdout.trim(), VERSION);

  const doc = runCli("doctor", REPO_ROOT);
  assert.equal(doc.status, 0);
  assert.match(doc.stdout, /rust-convert doctor: PASS/);

  const assessSelf = runCli("assess", REPO_ROOT, "--json");
  assert.equal(assessSelf.status, 0);
  assert.equal(JSON.parse(assessSelf.stdout).recommendation, "do-not-convert");

  const planEx = runCli("plan", path.join(REPO_ROOT, "examples", "polyglot-service"), "--json");
  assert.equal(planEx.status, 0);
  assert.equal(JSON.parse(planEx.stdout).strategy.mode, "strangler-hot-path");

  const badTimeout = runCli("oracle", "--cases", "x.jsonl", "--timeout", "abc");
  assert.equal(badTimeout.status, 1);
  assert.match(badTimeout.stderr, /Invalid numeric value/);

  const zeroTimeout = runCli("oracle", "--cases", "x.jsonl", "--timeout", "0");
  assert.equal(zeroTimeout.status, 1);
  assert.match(zeroTimeout.stderr, /Invalid numeric value/);

  const missingVal = runCli("memory", "add", "--rule");
  assert.equal(missingVal.status, 1);
  assert.match(missingVal.stderr, /Missing value/);

  const list = runCli("install", "--list");
  assert.equal(list.status, 0);
  assert.match(list.stdout, /Pi Coding Agent/);
  assert.match(list.stdout, /Claude Code/);
});
