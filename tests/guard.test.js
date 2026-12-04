import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { lockGuard, verifyGuard } from "../src/guard/integrity-guard.js";

function makeTempDir(prefix = "rc-guard-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function write(root, rel, content) {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}

test("guard lock + verify passes on unchanged strict tests, CRLF->LF fixture parity, and block-comment SAFETY", () => {
  const dir = makeTempDir();
  try {
    write(
      dir,
      "tests/parity_test.rs",
      "#[test]\nfn test_exact() {\n    assert_eq!(rust_prompt, python_bytes);\n}\n"
    );
    write(dir, "oracle/cases.jsonl", '{"id":"c1"}\r\n{"id":"c2"}\r\n');
    write(
      dir,
      "src/lib.rs",
      "/* SAFETY: caller guarantees valid pointer */\nunsafe { *p }\n// todo!() later\n"
    );

    const lock = lockGuard(dir);
    assert.equal(lock.testFiles, 1);
    assert.equal(lock.strictAssertions, 1);
    assert.equal(lock.fixtureCount, 1);

    // Simulate Linux CI checkout converting CRLF -> LF on text fixture
    write(dir, "oracle/cases.jsonl", '{"id":"c1"}\n{"id":"c2"}\n');

    const res = verifyGuard(dir);
    assert.equal(res.ok, true, `Unexpected violations: ${JSON.stringify(res.violations)}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("guard catches comment-out, .is_ok() laundering, tautologies, cfg(any()), focus, and polyglot weakens", () => {
  const cases = [
    [
      "rust-comment-out",
      "tests/a.rs",
      "#[test]\nfn t(){ assert_eq!(f(1), 2); }\n",
      "#[test]\nfn t(){ // assert_eq!(f(1), 2);\n }\n",
      "GUARD-ASSERTION-WEAKENED",
    ],
    [
      "rust-launder-is_ok",
      "tests/a.rs",
      "#[test]\nfn t(){ assert_eq!(parse(x), Ok(5)); }\n",
      "#[test]\nfn t(){ assert_eq!(parse(x).is_ok(), true); }\n",
      "GUARD-ASSERTION-LAUNDERED",
    ],
    [
      "rust-tautology",
      "tests/a.rs",
      "#[test]\nfn t(){ assert_eq!(f(1), 2); }\n",
      "#[test]\nfn t(){ assert_eq!(2, 2); }\n",
      "GUARD-TAUTOLOGY",
    ],
    [
      "rust-cfg-disable",
      "tests/a.rs",
      "#[test]\nfn t(){ assert_eq!(f(1), 2); }\n",
      "#[cfg(any())]\n#[test]\nfn t(){ assert_eq!(f(1), 2); }\n",
      "GUARD-TEST-SKIPPED",
    ],
    [
      "js-comment-out",
      "src/a.test.js",
      "test('x', () => { expect(add(1,2)).toBe(3); expect(v).toBe(3); });\n",
      "test('x', () => { /* expect(add(1,2)).toBe(3); */ // expect(v).toBe(3);\n });\n",
      "GUARD-ASSERTION-WEAKENED",
    ],
    [
      "js-nested-call-weaken",
      "src/a.test.js",
      "test('x', () => { expect(add(1,2)).toBe(3); });\n",
      "test('x', () => { expect(add(1,2)).toBeTruthy(); });\n",
      "GUARD-ASSERTION-WEAKENED",
    ],
    [
      "js-only-focus",
      "src/a.test.js",
      "test('a', () => { expect(v).toBe(1); });\ntest('b', () => { expect(w).toBe(2); });\n",
      "test.only('a', () => { expect(v).toBe(1); });\ntest('b', () => { expect(w).toBe(2); });\n",
      "GUARD-TEST-FOCUSED",
    ],
    [
      "py-xfail",
      "tests/test_a.py",
      "def test_a():\n    assert f(1) == 2\n",
      "import pytest\n@pytest.mark.xfail\ndef test_a():\n    assert f(1) == 2\n",
      "GUARD-TEST-SKIPPED",
    ],
    [
      "py-skipif",
      "tests/test_a.py",
      "def test_a():\n    assert f(1) == 2\n",
      "import pytest\n@pytest.mark.skipif(True, reason='x')\ndef test_a():\n    assert f(1) == 2\n",
      "GUARD-TEST-SKIPPED",
    ],
    [
      "java-junit-weaken",
      "src/test/java/ATest.java",
      "class ATest { @Test void t(){ assertEquals(3, add(1,2)); } }\n",
      "class ATest { @Test void t(){ assertNotNull(add(1,2)); } }\n",
      "GUARD-ASSERTION-WEAKENED",
    ],
    [
      "csharp-xunit-weaken",
      "tests/ATests.cs",
      "public class ATests { [Fact] public void T(){ Assert.Equal(3, Add(1,2)); } }\n",
      "public class ATests { [Fact] public void T(){ Assert.NotNull(Add(1,2)); } }\n",
      "GUARD-ASSERTION-WEAKENED",
    ],
    [
      "go-testify-weaken",
      "a_test.go",
      "func TestA(t *testing.T){ assert.Equal(t, 3, Add(1,2)) }\n",
      "func TestA(t *testing.T){ assert.NotNil(t, Add(1,2)) }\n",
      "GUARD-ASSERTION-WEAKENED",
    ],
    [
      "expected-value-tamper",
      "tests/a.rs",
      "#[test]\nfn t(){ assert_eq!(f(1), 2); }\n",
      "#[test]\nfn t(){ assert_eq!(f(1), 999); }\n",
      "GUARD-TEST-MODIFIED",
    ],
  ];

  for (const [name, rel, before, after, expectedId] of cases) {
    const dir = makeTempDir(`rc-bypass-${name}-`);
    try {
      write(dir, rel, before);
      lockGuard(dir);
      write(dir, rel, after);
      const res = verifyGuard(dir);
      assert.equal(res.ok, false, `${name} should FAIL`);
      const ids = res.violations.map((v) => v.id);
      assert.ok(ids.includes(expectedId), `${name}: expected ${expectedId}, got ${ids.join(", ")}`);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

test("guard hashes >1 MiB fixtures, binary fixtures, detects deleted fixtures even with --allow-fixture-update, and flags unsafe fn", () => {
  const dir = makeTempDir("rc-bigfix-");
  try {
    write(dir, "tests/a.rs", "#[test]\nfn t(){ assert_eq!(f(1), 2); }\n");
    write(dir, "oracle/big.jsonl", '{"a":1}\n'.repeat(180000)); // ~1.44 MB
    write(dir, "testdata/out.golden", Buffer.from([0x00, 0x01, 0x02, 0xff]));
    lockGuard(dir);

    write(dir, "oracle/big.jsonl", '{"a":2}\n'.repeat(180000));
    fs.rmSync(path.join(dir, "testdata", "out.golden"));
    write(dir, "src/lib.rs", "pub unsafe fn bad_api() {}\npub fn stub() { todo!() }\n");

    const res = verifyGuard(dir, { allowFixtureUpdate: true });
    assert.equal(res.ok, false);
    const ids = new Set(res.violations.map((v) => v.id));
    assert.equal(ids.has("GUARD-FIXTURE-TAMPER"), false, "modified fixture excused by allowFixtureUpdate");
    assert.ok(ids.has("GUARD-FIXTURE-DELETED"), "deleted fixture must NEVER be excused");
    assert.ok(ids.has("GUARD-UNSAFE-UNDOCUMENTED"), "unsafe fn without SAFETY comment must be caught");
    assert.ok(ids.has("GUARD-STUB-LEFT"));

    const strictRes = verifyGuard(dir);
    assert.ok(strictRes.violations.some((v) => v.id === "GUARD-FIXTURE-TAMPER"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("guard verify --against <git-ref> defeats self-relocking after weakening tests", () => {
  const dir = makeTempDir("rc-gitref-");
  try {
    const git = (...args) =>
      spawnSync("git", args, { cwd: dir, encoding: "utf8", windowsHide: true });
    assert.equal(git("init", "-b", "main").status, 0);
    git("config", "user.name", "Tester");
    git("config", "user.email", "tester@example.com");

    write(dir, "tests/a.rs", "#[test]\nfn t(){ assert_eq!(f(1), 2); }\n");
    lockGuard(dir);
    git("add", ".");
    assert.equal(git("commit", "-m", "baseline").status, 0);

    // Agent weakens test and attempts to hide it by re-running lockGuard()
    write(dir, "tests/a.rs", "#[test]\nfn t(){ assert!(f(1).is_ok()); }\n");
    lockGuard(dir);

    // Local verify sees re-locked file, but --against HEAD catches the weakening against committed baseline!
    const anchored = verifyGuard(dir, { againstRef: "HEAD" });
    assert.equal(anchored.ok, false);
    assert.ok(anchored.violations.some((v) => v.id === "GUARD-ASSERTION-WEAKENED"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
