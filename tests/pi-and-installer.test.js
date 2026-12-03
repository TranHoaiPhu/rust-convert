import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import rustConvertPiExtension from "../extensions/pi-rust-convert.js";
import { installSkills, listBundledSkills } from "../src/installer/harnesses.js";
import { validatePluginRepository } from "../src/validator/plugin-check.js";

const REPO_ROOT = path.resolve(".");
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

  const badDir = fs.mkdtempSync(path.join(os.tmpdir(), "rc-bad-plugin-"));
  try {
    fs.writeFileSync(path.join(badDir, "package.json"), JSON.stringify({ name: "demo", version: "1.0.0" }));
    fs.writeFileSync(path.join(badDir, "plugin.json"), JSON.stringify({ name: "demo", version: "9.9.9", logo: "missing.svg" }));
    const badRes = validatePluginRepository(badDir);
    assert.equal(badRes.ok, false);
    assert.ok(badRes.errors.some((e) => e.includes("version")));
    assert.ok(badRes.errors.some((e) => e.includes("missing.svg")));
  } finally {
    fs.rmSync(badDir, { recursive: true, force: true });
  }
});

test("Pi extension registers 5 tools and 3 commands and executes them cleanly", async () => {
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
    fs.mkdirSync(path.join(tmp, "src", "core"), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, "src", "core", "calc.py"),
      Array.from({ length: 30 }, (_, i) => `def fn_${i}(n):\n    return sum(range(n)) + ${i}`).join("\n"),
      "utf8"
    );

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

    const verifyRes = await tools.get("rust_convert_guard").execute("t4", { action: "verify" }, null, null, ctx);
    assert.equal(verifyRes.details.ok, true);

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

test("installSkills copies all bundled skills non-invasively for multiple harnesses", () => {
  const skills = listBundledSkills(REPO_ROOT);
  assert.equal(skills.length, 6);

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

test("CLI binary runs --version, doctor, install --list, and exits cleanly", () => {
  const ver = spawnSync(process.execPath, [CLI_BIN, "--version"], { encoding: "utf8" });
  assert.equal(ver.status, 0);
  assert.equal(ver.stdout.trim(), "1.0.0");

  const doc = spawnSync(process.execPath, [CLI_BIN, "doctor", REPO_ROOT], { encoding: "utf8" });
  assert.equal(doc.status, 0);
  assert.match(doc.stdout, /rust-convert doctor: PASS/);

  const list = spawnSync(process.execPath, [CLI_BIN, "install", "--list"], { encoding: "utf8" });
  assert.equal(list.status, 0);
  assert.match(list.stdout, /Pi Coding Agent/);
  assert.match(list.stdout, /Claude Code/);
});
