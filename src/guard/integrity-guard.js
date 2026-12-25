/**
 * Anti-test-weakening and golden-fixture SHA-256 integrity guard.
 * Supports `--against <git-ref>` anchoring to prevent PR self-relocking.
 *
 * @module
 */
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { detectLanguageForFile, isTestFile } from "../analyzer/languages.js";
import { GUARD_LOCK_FILE, SEVERITIES, STATE_DIR } from "../constants.js";
import { isProbablyBinary, walkRepositoryWithMeta } from "../utils/fs-walk.js";
import { extractBalancedParens, splitTopLevelArgs, stripCodeNoise } from "../utils/lexer.js";

const GOLDEN_FILE_RE =
  /\.(?:jsonl|golden|snap)$|(?:^|\/)(?:fixtures?|goldens?|oracle|cases|testdata|__snapshots__)\/[^/]+$/i;

const TEST_CASE_RES = [
  /#\[(?:tokio::|async_std::|rstest::)?test(?:\([^)]*\))?\]/g,
  /^\s*(?:async\s+)?def\s+test_\w+\s*\(/gm,
  /\b(?:test|it)\s*(?:\.(?:only|skip|todo))?\s*\(\s*["'`]/g,
  /\bx(?:it|test)\s*\(\s*["'`]/g,
  /^\s*func\s+Test\w+\s*\(/gm,
  /(?:^|\s)@Test\b/gm,
  /\[(?:Fact|Theory)(?:\s*\([^)]*\))?\]/g,
];

const SKIP_TEST_RES = [
  /#\[ignore(?:\s*=\s*["'][^"']*["'])?\]/g,
  /#\[cfg\s*\(\s*(?:any\s*\(\s*\)|false)\s*\)\]/gi,
  /@pytest\.mark\.(?:skip|skipif|xfail)\b/g,
  /@unittest\.skip(?:If|Unless)?\b/g,
  /\bpytest\.(?:skip|xfail)\s*\(/g,
  /\b(?:test|it|describe)\.(?:skip|todo)\s*\(/g,
  /\bx(?:it|test|describe)\s*\(/g,
  /\bt\.Skip(?:f|Now)?\s*\(/g,
  /(?:^|\s)@(?:Disabled|Ignore)\b/gm,
  /\[(?:Fact|Theory)\s*\([^)]*\bSkip\s*=/g,
];

const FOCUS_TEST_RES = [/\b(?:test|it|describe)\.only\s*\(/g];

const STUB_RE = /\b(?:unimplemented|todo)!\s*\(/g;

const LITERAL_RE = /^(?:-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|True|False|null|None|undefined|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')$/;
const LAUNDER_EXPR_RE = /\.(?:is_ok|is_some|is_err|is_none)\s*\(\s*\)$|\bis\s+not\s+None$|\b!==?\s*(?:null|undefined)$/;
const BOOL_LITERAL_RE = /^(?:true|false|True|False)$/;

function normalizeEol(text) {
  return text.replace(/\r\n/g, "\n");
}

function sha256TextNormalized(text) {
  return crypto.createHash("sha256").update(normalizeEol(text), "utf8").digest("hex");
}

/**
 * Hash any file of arbitrary size. UTF-8 text files normalize CRLF->LF for Windows/Linux CI parity;
 * binary files (NUL byte in first 8 KiB) hash exact raw bytes.
 */
function hashFixtureFile(absPath) {
  const stat = fs.statSync(absPath);
  const fd = fs.openSync(absPath, "r");
  const probeSize = Math.min(stat.size, 8192);
  const probe = Buffer.alloc(probeSize);
  let bytesRead = 0;
  try {
    if (probeSize > 0) {
      bytesRead = fs.readSync(fd, probe, 0, probeSize, 0);
    }
  } finally {
    fs.closeSync(fd);
  }

  const binary = isProbablyBinary(probe.subarray(0, bytesRead));
  const hash = crypto.createHash("sha256");
  const readFd = fs.openSync(absPath, "r");
  const chunkBuf = Buffer.alloc(64 * 1024);
  let lineCount = 0;
  let carryCr = false;

  try {
    while (true) {
      const n = fs.readSync(readFd, chunkBuf, 0, chunkBuf.length, null);
      if (n <= 0) {
        break;
      }
      const slice = chunkBuf.subarray(0, n);
      if (binary) {
        hash.update(slice);
      } else {
        // Stream-normalize CRLF -> LF without loading large files into memory.
        const out = [];
        for (let i = 0; i < slice.length; i += 1) {
          const b = slice[i];
          if (carryCr) {
            if (b === 0x0a) {
              out.push(0x0a);
              lineCount += 1;
              carryCr = false;
              continue;
            }
            out.push(0x0d);
            carryCr = false;
          }
          if (b === 0x0d) {
            carryCr = true;
          } else {
            if (b === 0x0a) {
              lineCount += 1;
            }
            out.push(b);
          }
        }
        if (out.length > 0) {
          hash.update(Buffer.from(out));
        }
      }
    }
    if (!binary && carryCr) {
      hash.update(Buffer.from([0x0d]));
    }
  } finally {
    fs.closeSync(readFd);
  }

  return {
    sha256: hash.digest("hex"),
    bytes: stat.size,
    binary,
    eolNormalized: !binary,
    lines: binary ? null : lineCount + (stat.size > 0 ? 1 : 0),
  };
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

function isTautologyPair(lhs, rhs) {
  const a = lhs.trim();
  const b = rhs.trim();
  if (!a || !b) {
    return false;
  }
  if (a === b) {
    return true;
  }
  if (LITERAL_RE.test(a) && LITERAL_RE.test(b) && a === b) {
    return true;
  }
  return false;
}

function isLaunderedPair(lhs, rhs) {
  const a = lhs.trim();
  const b = rhs.trim();
  return (
    (LAUNDER_EXPR_RE.test(a) && BOOL_LITERAL_RE.test(b)) ||
    (LAUNDER_EXPR_RE.test(b) && BOOL_LITERAL_RE.test(a))
  );
}

/**
 * Scan comment-stripped test code with balanced-parenthesis awareness so nested calls like
 * `expect(add(1, 2)).toBe(3)` and laundered forms like `assert_eq!(parse(x).is_ok(), true)`
 * are classified accurately across Rust, Python, JS/TS, Java, C#, and Go.
 */
function analyzeAssertions(codeNoStrings, codeNoComments, langId) {
  let strictAssertions = 0;
  let weakAssertions = 0;
  let launderedAssertions = 0;
  let tautologyAssertions = 0;

  // Locate assertion call heads in string-stripped code (exact 1:1 index alignment with codeNoComments)
  // so string fixtures inside test helpers never count as assertions.
  const twoArgStrictRe =
    /\b(?:assert_eq!|assert_ne!|assert(?:Strict|Deep|Dict|List|Almost|Array|Iterable)?Equals?|assertSame|assert\.(?:strictEqual|deepStrictEqual|deepEqual|equal|Equal|Exactly|JSONEq)|require\.(?:Equal|Exactly|JSONEq)|Assert\.(?:Equal|StrictEqual|AreEqual|Same))\s*\(/g;

  let m;
  while ((m = twoArgStrictRe.exec(codeNoStrings)) !== null) {
    const openIdx = m.index + m[0].length - 1;
    const balanced = extractBalancedParens(codeNoComments, openIdx);
    if (!balanced) {
      continue;
    }
    const args = splitTopLevelArgs(balanced.args);
    const isGoTestify = langId === "go" && args.length >= 3;
    const lhs = isGoTestify ? args[1] : args[0] || "";
    const rhs = isGoTestify ? args[2] : args[1] || "";

    if (isTautologyPair(lhs, rhs)) {
      tautologyAssertions += 1;
    } else if (isLaunderedPair(lhs, rhs)) {
      launderedAssertions += 1;
      weakAssertions += 1;
    } else {
      strictAssertions += 1;
    }
  }

  // 2. Rust assert_matches! and assert!(...)
  const rustMatchesRe = /\bassert_matches!\s*\(/g;
  while (rustMatchesRe.exec(codeNoStrings) !== null) {
    strictAssertions += 1;
  }

  const rustAssertRe = /\bassert!\s*\(/g;
  while ((m = rustAssertRe.exec(codeNoStrings)) !== null) {
    const openIdx = m.index + m[0].length - 1;
    const balanced = extractBalancedParens(codeNoComments, openIdx);
    if (!balanced) {
      continue;
    }
    const firstArg = (splitTopLevelArgs(balanced.args)[0] || "").trim();
    if (firstArg === "true" || /^(\S+)\s*==\s*\1$/.test(firstArg)) {
      tautologyAssertions += 1;
    } else if (/\.(?:is_ok|is_some)\s*\(\s*\)/.test(firstArg)) {
      weakAssertions += 1;
    } else if (/==|!=/.test(firstArg)) {
      strictAssertions += 1;
    }
  }

  // 3. Jest/Vitest expect(<balanced>).<matcher>(<balanced>)
  const expectRe = /\bexpect\s*\(/g;
  while ((m = expectRe.exec(codeNoStrings)) !== null) {
    const openIdx = m.index + m[0].length - 1;
    const subject = extractBalancedParens(codeNoComments, openIdx);
    if (!subject) {
      continue;
    }
    const tail = codeNoStrings.slice(subject.endIndex + 1, subject.endIndex + 80);
    const strictMatcher = /^\s*(?:\.not)?\.(toBe|toEqual|toStrictEqual|toMatchObject|toContainEqual)\s*\(/.exec(tail);
    if (strictMatcher) {
      const matcherOpen = subject.endIndex + 1 + strictMatcher[0].length - 1;
      const expected = extractBalancedParens(codeNoComments, matcherOpen);
      const expectedArg = expected ? (splitTopLevelArgs(expected.args)[0] || "").trim() : "";
      const subjText = subject.args.trim();
      if (isTautologyPair(subjText, expectedArg)) {
        tautologyAssertions += 1;
      } else if (isLaunderedPair(subjText, expectedArg)) {
        launderedAssertions += 1;
        weakAssertions += 1;
      } else {
        strictAssertions += 1;
      }
      continue;
    }
    if (/^\s*(?:\.not)?\.(?:toBeTruthy|toBeDefined|toBeNull|toBeUndefined)\s*\(/.test(tail)) {
      weakAssertions += 1;
    }
  }

  // 4. Weak one-arg calls across Java / C# / Go / Python / Node
  const weakCallRe =
    /\b(?:assert(?:True|NotNull|IsNotNone)|Assert\.(?:True|NotNull|IsNotNull)|(?:assert|require)\.(?:True|NotNil))\s*\(/g;
  while ((m = weakCallRe.exec(codeNoStrings)) !== null) {
    const openIdx = m.index + m[0].length - 1;
    const balanced = extractBalancedParens(codeNoComments, openIdx);
    const arg0 = balanced ? (splitTopLevelArgs(balanced.args)[0] || "").trim() : "";
    if (arg0 === "true" || arg0 === "True") {
      tautologyAssertions += 1;
    }
    weakAssertions += 1;
  }

  // 5. Python bare `assert ...` statements
  if (langId === "python") {
    const rawLines = codeNoComments.split(/\r?\n/);
    const cleanLines = codeNoStrings.split(/\r?\n/);
    for (let i = 0; i < cleanLines.length; i += 1) {
      if (!/^\s*assert\s+/.test(cleanLines[i])) {
        continue;
      }
      const match = /^\s*assert\s+(.+)$/.exec(rawLines[i] || "");
      if (!match) {
        continue;
      }
      const expr = match[1].split(",")[0].trim();
      if (expr === "True") {
        tautologyAssertions += 1;
        weakAssertions += 1;
        continue;
      }
      const eqMatch = /^(.+?)\s*(==|!=)\s*(.+)$/.exec(expr);
      if (eqMatch) {
        if (isTautologyPair(eqMatch[1], eqMatch[3])) {
          tautologyAssertions += 1;
        } else if (isLaunderedPair(eqMatch[1], eqMatch[3])) {
          launderedAssertions += 1;
          weakAssertions += 1;
        } else {
          strictAssertions += 1;
        }
      } else if (/\bis\s+not\s+None\b/.test(expr)) {
        weakAssertions += 1;
      }
    }
  }

  return { strictAssertions, weakAssertions, launderedAssertions, tautologyAssertions };
}

/**
 * Detect `unsafe {`, `unsafe fn`, `unsafe impl`, and `unsafe trait` without a preceding
 * `// SAFETY:` or `/* SAFETY:` justification comment.
 */
function findUnannotatedUnsafeLines(rawContent, codeNoComments) {
  const rawLines = rawContent.split(/\r?\n/);
  const cleanLines = codeNoComments.split(/\r?\n/);
  const hits = [];

  for (let i = 0; i < cleanLines.length; i += 1) {
    if (!/\bunsafe\s*(?:\{|fn\b|impl\b|trait\b)/.test(cleanLines[i])) {
      continue;
    }
    const windowStart = Math.max(0, i - 4);
    const nearbyRaw = rawLines.slice(windowStart, i + 1).join("\n");
    if (!/(?:\/\/|\/\*[\s\S]*?)\s*SAFETY:/i.test(nearbyRaw)) {
      hits.push(i + 1);
    }
  }
  return hits;
}

function getGitHead(rootDir) {
  const proc = spawnSync("git", ["rev-parse", "HEAD"], {
    cwd: rootDir,
    encoding: "utf8",
    windowsHide: true,
  });
  if (proc.status === 0 && proc.stdout) {
    return proc.stdout.trim();
  }
  return null;
}

function loadLockFromGitRef(rootDir, gitRef) {
  const relLock = `${STATE_DIR}/${GUARD_LOCK_FILE}`;
  const proc = spawnSync("git", ["show", `${gitRef}:${relLock}`], {
    cwd: rootDir,
    encoding: "utf8",
    windowsHide: true,
  });
  if (proc.status !== 0) {
    throw new Error(`Could not read ${relLock} from git ref "${gitRef}": ${(proc.stderr || "").trim()}`);
  }
  return JSON.parse(proc.stdout);
}

function inspectGuardTree(rootDir) {
  const root = path.resolve(rootDir);
  const { files } = walkRepositoryWithMeta(root, { maxFiles: Infinity });
  const tests = {};
  const fixtures = {};
  const rustHygiene = [];

  for (const file of files) {
    if (GOLDEN_FILE_RE.test(file.relPath)) {
      fixtures[file.relPath] = hashFixtureFile(file.absPath);
      continue;
    }

    const langId = detectLanguageForFile(file.relPath);
    if (!langId || langId === "ui") {
      continue;
    }

    let content;
    try {
      const buf = fs.readFileSync(file.absPath);
      if (isProbablyBinary(buf)) {
        continue;
      }
      content = buf.toString("utf8");
    } catch {
      continue;
    }

    const isRustFile = langId === "rust";
    const codeNoComments = stripCodeNoise(content, langId, { stripStrings: false });
    const codeNoStrings = stripCodeNoise(content, langId, { stripStrings: true });
    const fileIsTest =
      isTestFile(file.relPath, langId) ||
      (isRustFile && /#\[(?:cfg\(test\)|(?:tokio::|async_std::)?test)/.test(codeNoComments));

    if (isRustFile) {
      const stubs = (codeNoStrings.match(STUB_RE) || []).length;
      const unsafeLines = findUnannotatedUnsafeLines(content, codeNoComments);
      if (stubs > 0 || unsafeLines.length > 0) {
        rustHygiene.push({
          file: file.relPath,
          stubs,
          unannotatedUnsafeLines: unsafeLines,
        });
      }
    }

    if (fileIsTest) {
      const assertions = analyzeAssertions(codeNoStrings, codeNoComments, langId);
      tests[file.relPath] = {
        language: langId,
        sha256: sha256TextNormalized(content),
        testCases: countMatches(codeNoStrings, TEST_CASE_RES),
        ...assertions,
        skippedTests: countMatches(codeNoStrings, SKIP_TEST_RES),
        focusedTests: countMatches(codeNoStrings, FOCUS_TEST_RES),
      };
    }
  }

  return { root, tests, fixtures, rustHygiene };
}

export function getGuardLockPath(rootDir) {
  return path.join(path.resolve(rootDir), STATE_DIR, GUARD_LOCK_FILE);
}

/**
 * Snapshot test assertion rigor, test file hashes, golden fixture hashes, and git HEAD.
 */
export function lockGuard(rootDir) {
  const snapshot = inspectGuardTree(rootDir);
  const lockPath = getGuardLockPath(snapshot.root);
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });

  const gitHead = getGitHead(snapshot.root);
  const lockData = {
    schema: "rust-convert/guard-lock@2",
    createdAt: new Date().toISOString(),
    gitHead,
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
    gitHead,
    fixtureCount: Object.keys(snapshot.fixtures).length,
    ...totals,
  };
}

/**
 * Verify that tests were not weakened, laundered, commented out, skipped, tautologized,
 * or fixtures tampered with during migration. Supports `--against <git-ref>` to defeat re-locking.
 */
export function verifyGuard(rootDir, options = {}) {
  const {
    allowFixtureUpdate = false,
    allowTestEdits = false,
    stateless = false,
    againstRef = null,
  } = options;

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
        detail: `unsafe construct(s) without preceding // SAFETY: or /* SAFETY: */ proof at line(s) ${item.unannotatedUnsafeLines.join(", ")}.`,
        fix: "Remove unsafe or document exact soundness invariants with // SAFETY: immediately above each block/fn/impl.",
      });
    }
  }

  let baseline = null;
  let lockSource = null;

  if (againstRef) {
    baseline = loadLockFromGitRef(snapshot.root, againstRef);
    lockSource = `git:${againstRef}:${STATE_DIR}/${GUARD_LOCK_FILE}`;
  } else if (fs.existsSync(lockPath)) {
    baseline = JSON.parse(fs.readFileSync(lockPath, "utf8"));
    lockSource = lockPath;
  } else if (!stateless) {
    violations.push({
      id: "GUARD-NO-LOCK",
      severity: SEVERITIES.HIGH,
      file: `${STATE_DIR}/${GUARD_LOCK_FILE}`,
      detail: "No guard-lock.json baseline found. Assertion weakening cannot be verified without a pre-port lock.",
      fix: "Run `npx rust-convert guard lock .` before modifying code or tests.",
    });
    return {
      schema: "rust-convert/guard-verify@2",
      ok: false,
      target: snapshot.root,
      lockPath: null,
      checkedTestFiles: Object.keys(snapshot.tests).length,
      checkedFixtures: Object.keys(snapshot.fixtures).length,
      violations,
    };
  }

  if (baseline) {
    for (const [relPath, oldMeta] of Object.entries(baseline.fixtures || {})) {
      const curMeta = snapshot.fixtures[relPath];
      if (!curMeta) {
        // Deleted fixtures are never excused by --allow-fixture-update.
        violations.push({
          id: "GUARD-FIXTURE-DELETED",
          severity: SEVERITIES.CRITICAL,
          file: relPath,
          detail: "Locked golden/oracle fixture file was deleted.",
          fix: "Restore the golden fixture; never delete cases to turn a red oracle green.",
        });
      } else if (!allowFixtureUpdate && curMeta.sha256 !== oldMeta.sha256) {
        violations.push({
          id: "GUARD-FIXTURE-TAMPER",
          severity: SEVERITIES.CRITICAL,
          file: relPath,
          detail: `Golden/oracle fixture modified (${oldMeta.bytes}B -> ${curMeta.bytes}B, SHA-256 changed).`,
          fix: "Fix the Rust port instead of editing golden fixtures, or obtain explicit user sign-off and re-lock.",
        });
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
        const weakNote = weakDelta > 0 ? ` while weak/laundered assertions increased by +${weakDelta}` : "";
        violations.push({
          id: "GUARD-ASSERTION-WEAKENED",
          severity: SEVERITIES.CRITICAL,
          file: relPath,
          detail: `Strict assertions dropped from ${oldTest.strictAssertions} to ${curTest.strictAssertions}${weakNote}.`,
          fix: "Restore exact equality assertions; never comment out, launder, or relax assertions to pass CI.",
        });
      } else if (
        curTest.weakAssertions > oldTest.weakAssertions &&
        curTest.strictAssertions === oldTest.strictAssertions &&
        curTest.testCases === oldTest.testCases
      ) {
        violations.push({
          id: "GUARD-WEAK-ASSERTION-ADDED",
          severity: SEVERITIES.MEDIUM,
          file: relPath,
          detail: `Weak assertions increased from ${oldTest.weakAssertions} to ${curTest.weakAssertions} without adding strict assertions.`,
          fix: "Assert exact output bytes/values rather than only Ok/Some/truthiness.",
        });
      }

      if (curTest.launderedAssertions > (oldTest.launderedAssertions || 0)) {
        violations.push({
          id: "GUARD-ASSERTION-LAUNDERED",
          severity: SEVERITIES.CRITICAL,
          file: relPath,
          detail: `Laundered assertion(s) detected (e.g. assert_eq!(x.is_ok(), true)) increased from ${oldTest.launderedAssertions || 0} to ${curTest.launderedAssertions}.`,
          fix: "Compare the actual output value/bytes directly instead of wrapping .is_ok()/.is_some() inside assert_eq!.",
        });
      }

      if (curTest.tautologyAssertions > (oldTest.tautologyAssertions || 0)) {
        violations.push({
          id: "GUARD-TAUTOLOGY",
          severity: SEVERITIES.CRITICAL,
          file: relPath,
          detail: `Tautology assertion(s) (e.g. assert_eq!(2, 2), assert!(true)) increased from ${oldTest.tautologyAssertions || 0} to ${curTest.tautologyAssertions}.`,
          fix: "Assert against the function under test, never constant-to-constant tautologies.",
        });
      }

      if (curTest.skippedTests > oldTest.skippedTests) {
        violations.push({
          id: "GUARD-TEST-SKIPPED",
          severity: SEVERITIES.HIGH,
          file: relPath,
          detail: `Skipped/disabled tests (#[ignore], #[cfg(any())], skipif, xfail, xit) increased from ${oldTest.skippedTests} to ${curTest.skippedTests}.`,
          fix: "Re-enable the test and fix the underlying behavior mismatch.",
        });
      }

      if (curTest.focusedTests > (oldTest.focusedTests || 0)) {
        violations.push({
          id: "GUARD-TEST-FOCUSED",
          severity: SEVERITIES.HIGH,
          file: relPath,
          detail: `Focused test selector (.only) increased from ${oldTest.focusedTests || 0} to ${curTest.focusedTests}, silently skipping sibling tests.`,
          fix: "Remove .only so the full test suite executes.",
        });
      }

      if (
        !allowTestEdits &&
        oldTest.sha256 &&
        curTest.sha256 !== oldTest.sha256 &&
        curTest.strictAssertions <= oldTest.strictAssertions
      ) {
        violations.push({
          id: "GUARD-TEST-MODIFIED",
          severity: SEVERITIES.HIGH,
          file: relPath,
          detail: "Locked test file hash changed without increasing strict assertion coverage (potential expected-value tampering).",
          fix: "Revert edits to locked test files or review the git diff explicitly with the user before re-locking.",
        });
      }
    }
  }

  for (const [relPath, curTest] of Object.entries(snapshot.tests)) {
    if (curTest.testCases > 0 && curTest.strictAssertions === 0 && curTest.weakAssertions > 0) {
      violations.push({
        id: "GUARD-ONLY-WEAK-ASSERTIONS",
        severity: SEVERITIES.HIGH,
        file: relPath,
        detail: `Test file has ${curTest.weakAssertions} weak assertion(s) and 0 strict equality assertions.`,
        fix: "Replace broad status checks with exact value or byte-level assertions.",
      });
    }
    if (!baseline && curTest.focusedTests > 0) {
      violations.push({
        id: "GUARD-TEST-FOCUSED",
        severity: SEVERITIES.HIGH,
        file: relPath,
        detail: `Test file contains ${curTest.focusedTests} .only focused selector(s).`,
        fix: "Remove .only before gating.",
      });
    }
  }

  return {
    schema: "rust-convert/guard-verify@2",
    ok: violations.length === 0,
    target: snapshot.root,
    lockPath: lockSource,
    checkedTestFiles: Object.keys(snapshot.tests).length,
    checkedFixtures: Object.keys(snapshot.fixtures).length,
    violations,
  };
}
