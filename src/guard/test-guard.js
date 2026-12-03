import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { GUARD_LOCK_FILE, SEVERITIES, STATE_DIR } from "../constants.js";
import { readTextSafe, walkRepository } from "../utils/fs-walk.js";
import { detectLanguageForFile, isTestFile } from "../analyzer/languages.js";

const GOLDEN_FILE_RE = /\.(?:jsonl|golden|snap)$|(?:^|\/)(?:fixtures?|goldens?|oracle|cases)\/[^/]+\.(?:json|txt|csv|xml|yaml|yml)$/i;

const TEST_CASE_RES = [
  /#\[(?:tokio::|async_std::)?test(?:\([^)]*\))?\]/g,
  /^\s*(?:async\s+)?def\s+test_\w+\s*\(/gm,
  /\b(?:test|it)\s*\(\s*["'`]/g,
  /^\s*func\s+Test\w+\s*\(/gm,
  /@Test\b/g,
  /\[(?:Fact|Theory)\b/g,
];

const STRICT_ASSERT_RES = [
  /\bassert_eq!\s*\(/g,
  /\bassert_ne!\s*\(/g,
  /\bassert_matches!\s*\(/g,
  /\bassert(?:Strict)?Equal\s*\(/g,
  /\bassertDeepEqual\s*\(/g,
  /\bassertDictEqual\s*\(/g,
  /\bassertListEqual\s*\(/g,
  /\bassertAlmostEqual\s*\(/g,
  /\bassert\.strictEqual\s*\(/g,
  /\bassert\.deepStrictEqual\s*\(/g,
  /\bassert\.deepEqual\s*\(/g,
  /\bassert\.equal\s*\(/g,
  /\bexpect\([^)]*\)\.(?:toBe|toEqual|toStrictEqual|toMatchObject|toContainEqual)\s*\(/g,
  /^\s*assert\s+.+(?:==|!=)/gm,
];

const WEAK_ASSERT_RES = [
  /\bassert!\s*\([^;)]*\.(?:is_ok|is_some)\s*\(\s*\)\s*\)/g,
  /^\s*assert\s+.+\bis\s+not\s+None\b/gm,
  /\bexpect\([^)]*\)\.(?:toBeTruthy|toBeDefined|not\.toBeNull|not\.toBeUndefined)\s*\(/g,
  /\bassert(?:True|NotNull|IsNotNone)\s*\(/g,
];

const SKIP_TEST_RES = [
  /#\[ignore(?:\s*=\s*["'][^"']*["'])?\]/g,
  /@(?:pytest\.mark\.skip|unittest\.skip)\b/g,
  /\b(?:test|it|describe)\.skip\s*\(/g,
  /\bt\.Skip(?:f|Now)?\s*\(/g,
  /@(?:Disabled|Ignore)\b/g,
];

const STUB_RE = /\b(?:unimplemented|todo)!\s*\(/g;

function sha256(content) {
  return crypto.createHash("sha256").update(content, "utf8").digest("hex");
}

function countMatches(content, regexes) {
  let total = 0;
  for (const re of regexes) {
    re.lastIndex = 0;
    const matches = content.match(re);
    if (matches) {
      total += matches.length;
    }
  }
  return total;
}

function findUnannotatedUnsafeLines(content) {
  const lines = content.split(/\r?\n/);
  const hits = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (!/\bunsafe\s*\{/.test(lines[i])) {
      continue;
    }
    const windowStart = Math.max(0, i - 3);
    const nearby = lines.slice(windowStart, i + 1).join("\n");
    if (!/\/\/\s*SAFETY:/i.test(nearby)) {
      hits.push(i + 1);
    }
  }
  return hits;
}

function inspectGuardTree(rootDir) {
  const root = path.resolve(rootDir);
  const files = walkRepository(root);
  const tests = {};
  const fixtures = {};
  const rustHygiene = [];

  for (const file of files) {
    const content = readTextSafe(file.absPath);
    if (content === null) {
      continue;
    }

    if (GOLDEN_FILE_RE.test(file.relPath)) {
      fixtures[file.relPath] = {
        sha256: sha256(content),
        bytes: Buffer.byteLength(content, "utf8"),
        lines: content.split(/\r?\n/).length,
      };
      continue;
    }

    const langId = detectLanguageForFile(file.relPath);
    if (!langId || langId === "ui") {
      continue;
    }

    const isRustFile = langId === "rust";
    const fileIsTest = isTestFile(file.relPath, langId) || (isRustFile && /#\[(?:cfg\(test\)|(?:tokio::)?test)/.test(content));

    if (isRustFile) {
      const stubs = (content.match(STUB_RE) || []).length;
      const unsafeLines = findUnannotatedUnsafeLines(content);
      if (stubs > 0 || unsafeLines.length > 0) {
        rustHygiene.push({
          file: file.relPath,
          stubs,
          unannotatedUnsafeLines: unsafeLines,
        });
      }
    }

    if (fileIsTest) {
      tests[file.relPath] = {
        language: langId,
        sha256: sha256(content),
        testCases: countMatches(content, TEST_CASE_RES),
        strictAssertions: countMatches(content, STRICT_ASSERT_RES),
        weakAssertions: countMatches(content, WEAK_ASSERT_RES),
        skippedTests: countMatches(content, SKIP_TEST_RES),
      };
    }
  }

  return { root, tests, fixtures, rustHygiene };
}

export function getGuardLockPath(rootDir) {
  return path.join(path.resolve(rootDir), STATE_DIR, GUARD_LOCK_FILE);
}

/**
 * Snapshot test assertion rigor and golden oracle fixture hashes before porting starts.
 */
export function lockGuard(rootDir) {
  const snapshot = inspectGuardTree(rootDir);
  const lockPath = getGuardLockPath(snapshot.root);
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });

  const lockData = {
    schema: "rust-convert/guard-lock@1",
    createdAt: new Date().toISOString(),
    tests: snapshot.tests,
    fixtures: snapshot.fixtures,
  };

  fs.writeFileSync(lockPath, `${JSON.stringify(lockData, null, 2)}\n`, "utf8");

  const totals = Object.values(snapshot.tests).reduce(
    (acc, item) => {
      acc.testFiles += 1;
      acc.testCases += item.testCases;
      acc.strictAssertions += item.strictAssertions;
      acc.weakAssertions += item.weakAssertions;
      acc.skippedTests += item.skippedTests;
      return acc;
    },
    { testFiles: 0, testCases: 0, strictAssertions: 0, weakAssertions: 0, skippedTests: 0 }
  );

  return {
    lockPath,
    fixtureCount: Object.keys(snapshot.fixtures).length,
    ...totals,
  };
}

/**
 * Verify that tests were not weakened, deleted, skipped, or fixtures tampered with during migration.
 */
export function verifyGuard(rootDir, options = {}) {
  const { allowFixtureUpdate = false, stateless = false } = options;
  const snapshot = inspectGuardTree(rootDir);
  const lockPath = getGuardLockPath(snapshot.root);
  const violations = [];

  for (const item of snapshot.rustHygiene) {
    if (item.stubs > 0) {
      violations.push({
        id: "GUARD-STUB-LEFT",
        severity: SEVERITIES.CRITICAL,
        file: item.file,
        detail: `${item.stubs} unimplemented!/todo! placeholder(s) remaining in Rust code.`,
        fix: "Implement every stubbed path before gating the port.",
      });
    }
    if (item.unannotatedUnsafeLines.length > 0) {
      violations.push({
        id: "GUARD-UNSAFE-UNDOCUMENTED",
        severity: SEVERITIES.HIGH,
        file: item.file,
        detail: `unsafe block(s) without preceding // SAFETY: proof at line(s) ${item.unannotatedUnsafeLines.join(", ")}.`,
        fix: "Remove unsafe or document exact soundness invariants with // SAFETY: immediately above each block.",
      });
    }
  }

  let lockExists = fs.existsSync(lockPath);
  if (!lockExists && !stateless) {
    violations.push({
      id: "GUARD-NO-LOCK",
      severity: SEVERITIES.HIGH,
      file: path.relative(snapshot.root, lockPath).replace(/\\/g, "/"),
      detail: "No guard-lock.json baseline found. Assertion weakening cannot be verified without a pre-port lock.",
      fix: "Run `npx rust-convert guard lock .` before modifying code or tests.",
    });
    return {
      schema: "rust-convert/guard-verify@1",
      ok: false,
      target: snapshot.root,
      lockPath,
      checkedTestFiles: Object.keys(snapshot.tests).length,
      checkedFixtures: Object.keys(snapshot.fixtures).length,
      violations,
    };
  }

  if (lockExists) {
    const baseline = JSON.parse(fs.readFileSync(lockPath, "utf8"));

    if (!allowFixtureUpdate) {
      for (const [relPath, oldMeta] of Object.entries(baseline.fixtures || {})) {
        const curMeta = snapshot.fixtures[relPath];
        if (!curMeta) {
          violations.push({
            id: "GUARD-FIXTURE-DELETED",
            severity: SEVERITIES.CRITICAL,
            file: relPath,
            detail: "Locked golden/oracle fixture file was deleted.",
            fix: "Restore the golden fixture; never delete cases to turn a red oracle green.",
          });
        } else if (curMeta.sha256 !== oldMeta.sha256) {
          violations.push({
            id: "GUARD-FIXTURE-TAMPER",
            severity: SEVERITIES.CRITICAL,
            file: relPath,
            detail: `Golden/oracle fixture modified (${oldMeta.lines} -> ${curMeta.lines} lines, SHA-256 changed).`,
            fix: "Fix the Rust port instead of editing golden fixtures, or obtain explicit user sign-off and re-lock.",
          });
        }
      }
    }

    for (const [relPath, oldTest] of Object.entries(baseline.tests || {})) {
      const curTest = snapshot.tests[relPath];
      if (!curTest) {
        violations.push({
          id: "GUARD-TEST-DELETED",
          severity: SEVERITIES.CRITICAL,
          file: relPath,
          detail: `Locked test file was deleted (had ${oldTest.testCases} test case(s), ${oldTest.strictAssertions} strict assertion(s)).`,
          fix: "Restore the test file; never remove tests to achieve a green build.",
        });
        continue;
      }

      if (curTest.testCases < oldTest.testCases) {
        violations.push({
          id: "GUARD-TEST-COUNT-DROP",
          severity: SEVERITIES.CRITICAL,
          file: relPath,
          detail: `Test case count dropped from ${oldTest.testCases} to ${curTest.testCases}.`,
          fix: "Restore removed test cases.",
        });
      }

      if (curTest.strictAssertions < oldTest.strictAssertions) {
        const weakDelta = curTest.weakAssertions - oldTest.weakAssertions;
        const weakNote = weakDelta > 0
          ? ` while weak assertions (is_ok/is_some/truthy) increased by +${weakDelta}`
          : "";
        violations.push({
          id: "GUARD-ASSERTION-WEAKENED",
          severity: SEVERITIES.CRITICAL,
          file: relPath,
          detail: `Strict assertions dropped from ${oldTest.strictAssertions} to ${curTest.strictAssertions}${weakNote}.`,
          fix: "Restore exact equality assertions (assert_eq!/deepStrictEqual); never relax assertions to pass CI.",
        });
      } else if (curTest.weakAssertions > oldTest.weakAssertions && curTest.strictAssertions === oldTest.strictAssertions && curTest.testCases === oldTest.testCases) {
        violations.push({
          id: "GUARD-WEAK-ASSERTION-ADDED",
          severity: SEVERITIES.MEDIUM,
          file: relPath,
          detail: `Weak assertions (is_ok/is_some/truthy) increased from ${oldTest.weakAssertions} to ${curTest.weakAssertions} without adding strict assertions.`,
          fix: "Assert exact output bytes/values rather than only Ok/Some/truthiness.",
        });
      }

      if (curTest.skippedTests > oldTest.skippedTests) {
        violations.push({
          id: "GUARD-TEST-SKIPPED",
          severity: SEVERITIES.HIGH,
          file: relPath,
          detail: `Skipped/ignored tests increased from ${oldTest.skippedTests} to ${curTest.skippedTests}.`,
          fix: "Un-skip the failing test and fix the underlying behavior mismatch.",
        });
      }
    }
  }

  // Flag newly created Rust test files that rely solely on weak assertions (is_ok/is_some) with zero strict checks.
  for (const [relPath, curTest] of Object.entries(snapshot.tests)) {
    if (curTest.testCases > 0 && curTest.strictAssertions === 0 && curTest.weakAssertions > 0) {
      violations.push({
        id: "GUARD-ONLY-WEAK-ASSERTIONS",
        severity: SEVERITIES.HIGH,
        file: relPath,
        detail: `Test file has ${curTest.weakAssertions} weak assertion(s) (is_ok/is_some/truthy) and 0 strict equality assertions.`,
        fix: "Replace broad status checks with exact value or byte-level assertions.",
      });
    }
  }

  return {
    schema: "rust-convert/guard-verify@1",
    ok: violations.length === 0,
    target: snapshot.root,
    lockPath: lockExists ? lockPath : null,
    checkedTestFiles: Object.keys(snapshot.tests).length,
    checkedFixtures: Object.keys(snapshot.fixtures).length,
    violations,
  };
}
