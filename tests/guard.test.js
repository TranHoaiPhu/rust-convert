import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { lockGuard, verifyGuard } from "../src/guard/test-guard.js";

function makeTempRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rc-guard-"));
  fs.mkdirSync(path.join(dir, "tests"), { recursive: true });
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.mkdirSync(path.join(dir, "oracle"), { recursive: true });

  fs.writeFileSync(
    path.join(dir, "tests", "parity_test.rs"),
    [
      "#[test]",
      "fn test_emoji_json_exact() {",
      "    assert_eq!(rust_prompt, python_exact_bytes);",
      "}",
      "#[test]",
      "fn test_banker_rounding() {",
      "    assert_eq!(round_val(2.5), 2);",
      "}",
    ].join("\n"),
    "utf8"
  );
  fs.writeFileSync(
    path.join(dir, "oracle", "cases.jsonl"),
    `{"id":"c1","args":["hello"]}\n{"id":"c2","args":["\\ud83d\\udd25"]}\n`,
    "utf8"
  );
  fs.writeFileSync(
    path.join(dir, "src", "lib.rs"),
    "pub fn round_val(v: f64) -> i64 { v.round_ties_even() as i64 }\n",
    "utf8"
  );
  return dir;
}

test("guard lock + verify passes when tests and fixtures remain strict and intact", () => {
  const dir = makeTempRepo();
  try {
    const lock = lockGuard(dir);
    assert.equal(lock.testFiles, 1);
    assert.equal(lock.testCases, 2);
    assert.equal(lock.strictAssertions, 2);
    assert.equal(lock.weakAssertions, 0);
    assert.equal(lock.fixtureCount, 1);

    const res = verifyGuard(dir);
    assert.equal(res.ok, true);
    assert.equal(res.violations.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("guard verify catches assertion weakening (assert_eq! -> is_ok()) and #[ignore]", () => {
  const dir = makeTempRepo();
  try {
    lockGuard(dir);

    // Simulate an agent weakening an exact byte assertion and skipping a failing rounding test.
    fs.writeFileSync(
      path.join(dir, "tests", "parity_test.rs"),
      [
        "#[test]",
        "fn test_emoji_json_exact() {",
        "    assert!(rust_prompt.is_ok());",
        "}",
        "#[test]",
        "#[ignore = \"todo\"]",
        "fn test_banker_rounding() {",
        "    assert_eq!(round_val(2.5), 2);",
        "}",
      ].join("\n"),
      "utf8"
    );

    const res = verifyGuard(dir);
    assert.equal(res.ok, false);
    const ids = new Set(res.violations.map((v) => v.id));
    assert.ok(ids.has("GUARD-ASSERTION-WEAKENED"));
    assert.ok(ids.has("GUARD-TEST-SKIPPED"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("guard verify catches golden fixture tampering, stubs, and undocumented unsafe", () => {
  const dir = makeTempRepo();
  try {
    lockGuard(dir);

    fs.writeFileSync(path.join(dir, "oracle", "cases.jsonl"), `{"id":"c1","args":["hello"]}\n`, "utf8");
    fs.writeFileSync(
      path.join(dir, "src", "lib.rs"),
      [
        "pub fn stubbed() -> i32 { todo!() }",
        "pub fn bad_unsafe(p: *const i32) -> i32 { unsafe { *p } }",
        "// SAFETY: caller guarantees valid aligned pointer.",
        "pub fn good_unsafe(p: *const i32) -> i32 { unsafe { *p } }",
      ].join("\n"),
      "utf8"
    );

    const res = verifyGuard(dir);
    assert.equal(res.ok, false);
    const ids = new Set(res.violations.map((v) => v.id));
    assert.ok(ids.has("GUARD-FIXTURE-TAMPER"));
    assert.ok(ids.has("GUARD-STUB-LEFT"));
    assert.ok(ids.has("GUARD-UNSAFE-UNDOCUMENTED"));

    const unsafeViolation = res.violations.find((v) => v.id === "GUARD-UNSAFE-UNDOCUMENTED");
    assert.match(unsafeViolation.detail, /line\(s\) 2\b/);
    assert.doesNotMatch(unsafeViolation.detail, /4/);

    const allowedFixtures = verifyGuard(dir, { allowFixtureUpdate: true });
    assert.equal(allowedFixtures.violations.some((v) => v.id === "GUARD-FIXTURE-TAMPER"), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("guard verify catches deleted test files and weak-only new test suites", () => {
  const dir = makeTempRepo();
  try {
    lockGuard(dir);
    fs.rmSync(path.join(dir, "tests", "parity_test.rs"));
    fs.writeFileSync(
      path.join(dir, "tests", "weak_only_test.rs"),
      "#[test]\nfn test_weak() { assert!(res.is_ok()); }\n",
      "utf8"
    );

    const res = verifyGuard(dir);
    assert.equal(res.ok, false);
    const ids = new Set(res.violations.map((v) => v.id));
    assert.ok(ids.has("GUARD-TEST-DELETED"));
    assert.ok(ids.has("GUARD-ONLY-WEAK-ASSERTIONS"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
