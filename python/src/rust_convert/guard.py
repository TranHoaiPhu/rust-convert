from __future__ import annotations

import hashlib
import json
import os
import re
import subprocess
from pathlib import Path
from typing import Any

from .assess import ALWAYS_IGNORE_DIRS, BUILD_OUTPUT_DIRS, EXT_TO_LANG, VERSION, _is_test_file, strip_code_noise

STATE_DIR = ".rust-convert"
GUARD_LOCK_FILE = "guard-lock.json"

FIXTURE_EXTS = {".json", ".jsonl", ".golden", ".snap", ".csv", ".xml", ".bin", ".txt"}
FIXTURE_DIR_HINTS = {"fixtures", "fixture", "golden", "goldens", "snapshots", "__snapshots__", "testdata"}

STRICT_RE = re.compile(
    r"(?:\bassert_eq!\s*\(|\bassert_ne!\s*\(|\bassert\.strictEqual\s*\(|\bassert\.deepStrictEqual\s*\("
    r"|\bassert\.equal\s*\(|\bassert\.deepEqual\s*\(|\bassert\.match\s*\(|\bassertEqual\s*\(|\bassertDictEqual\s*\("
    r"|\bassertListEqual\s*\(|\bassertRaises\s*\(|\bassert\s+[^\n]*(?:==|!=|<=|>=|<|>|\bin\b|\bis\b)"
    r"|\.toEqual\s*\(|\.toStrictEqual\s*\(|\.toBe\s*\()"
)
WEAK_RE = re.compile(
    r"(?:\bassert!\s*\(\s*[^,\n)]+\.(?:is_ok|is_some)\s*\(\s*\)\s*\)"
    r"|\bassert_eq!\s*\([^,\n)]*\.(?:is_ok|is_some)\s*\(\s*\)\s*,\s*true\s*\)"
    r"|\bassert_eq!\s*\(\s*true\s*,\s*[^,\n)]*\.(?:is_ok|is_some)\s*\(\s*\)\s*\)"
    r"|\bassert!\s*\(\s*true\s*\)|\bassert\.ok\s*\(\s*true\s*\)|\bassert\s+True\b"
    r"|\bexpect\s*\(\s*true\s*\)\.toBe\s*\(\s*true\s*\))"
)
SKIP_RE = re.compile(
    r"(?:#\[\s*ignore\b|#\[\s*cfg\s*\(\s*any\s*\(\s*\)\s*\)\s*\]"
    r"|@pytest\.mark\.(?:skip|skipif|xfail)\b|@unittest\.skip\b"
    r"|\b(?:test|it|describe)\.(?:skip|only)\s*\(|\bxit\s*\(|\bxdescribe\s*\(|\bt\.Skip(?:f)?\s*\()"
)
STUB_RE = re.compile(r"\b(?:todo!|unimplemented!)\s*\(")
UNSAFE_RE = re.compile(r"\bunsafe\s*(?:\{|fn\b)")
COMMENTED_ASSERT_RE = re.compile(r"(?://|#)\s*(?:assert_eq!|assert_ne!|assert!|assert\.|assert\s+|expect\s*\()")
TEST_CASE_RE = re.compile(r"(?:#\[\s*test\s*\]|\bdef\s+test_\w+|\b(?:test|it)\s*\()")


def _sha256_file_crlf_norm(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        raw = fh.read()
    # Normalize CRLF to LF for text fixtures; preserve binary files verbatim.
    if b"\x00" not in raw[:4096]:
        raw = raw.replace(b"\r\n", b"\n")
    h.update(raw)
    return h.hexdigest()


def _is_fixture_file(rel: str, path: Path) -> bool:
    parts = [p.lower() for p in rel.split("/")]
    if any(p in FIXTURE_DIR_HINTS for p in parts[:-1]) and path.suffix.lower() in FIXTURE_EXTS:
        return True
    return path.suffix.lower() in {".golden", ".snap"}


def _inspect_test_file(rel: str, path: Path, lang: str) -> dict[str, Any]:
    raw = path.read_text("utf-8", errors="ignore")
    norm = raw.replace("\r\n", "\n")
    code = strip_code_noise(norm, lang, strip_strings=False)
    lines = norm.splitlines()
    code_lines = code.splitlines()

    strict_count = len(STRICT_RE.findall(code))
    weak_matches = WEAK_RE.findall(code)
    skip_matches = SKIP_RE.findall(code)
    stub_matches = STUB_RE.findall(code)
    commented_asserts = sum(1 for ln in lines if COMMENTED_ASSERT_RE.search(ln))
    test_cases = len(TEST_CASE_RE.findall(code))

    unannotated_unsafe = 0
    if lang == "rust":
        for idx, cln in enumerate(code_lines):
            if UNSAFE_RE.search(cln):
                prev = "\n".join(lines[max(0, idx - 3) : idx + 1])
                if "SAFETY:" not in prev:
                    unannotated_unsafe += 1

    return {
        "relPath": rel,
        "sha256": hashlib.sha256(norm.encode("utf-8")).hexdigest(),
        "testCases": test_cases,
        "strictAssertions": strict_count,
        "weakAssertions": len(weak_matches),
        "skippedOrFocused": len(skip_matches),
        "stubMacros": len(stub_matches),
        "commentedAssertions": commented_asserts,
        "unannotatedUnsafe": unannotated_unsafe,
    }


def _collect_guard_state(root: Path) -> tuple[dict[str, dict[str, Any]], dict[str, str]]:
    tests: dict[str, dict[str, Any]] = {}
    fixtures: dict[str, str] = {}
    for cur_root, dirs, files in os.walk(root):
        cur = Path(cur_root)
        rel_dir = cur.relative_to(root).as_posix()
        if rel_dir == ".":
            rel_dir = ""
        dirs[:] = [d for d in sorted(dirs) if d not in ALWAYS_IGNORE_DIRS and d not in BUILD_OUTPUT_DIRS]
        for fname in sorted(files):
            rel = f"{rel_dir}/{fname}" if rel_dir else fname
            full = cur / fname
            if _is_fixture_file(rel, full):
                fixtures[rel] = _sha256_file_crlf_norm(full)
                continue
            lang = EXT_TO_LANG.get(full.suffix.lower())
            if lang and lang != "ui" and _is_test_file(rel):
                tests[rel] = _inspect_test_file(rel, full, lang)
    return tests, fixtures


def lock_guard(root_dir: str | Path) -> dict[str, Any]:
    root = Path(root_dir).resolve()
    tests, fixtures = _collect_guard_state(root)
    lock_dir = root / STATE_DIR
    lock_dir.mkdir(parents=True, exist_ok=True)
    lock_path = lock_dir / GUARD_LOCK_FILE
    payload = {
        "version": VERSION,
        "tests": tests,
        "fixtures": fixtures,
    }
    lock_path.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    return {
        "lockPath": str(lock_path),
        "testFiles": len(tests),
        "testCases": sum(t["testCases"] for t in tests.values()),
        "strictAssertions": sum(t["strictAssertions"] for t in tests.values()),
        "weakAssertions": sum(t["weakAssertions"] for t in tests.values()),
        "fixtureCount": len(fixtures),
    }


def _load_baseline_from_git(root: Path, git_ref: str) -> dict[str, Any] | None:
    proc = subprocess.run(
        ["git", "show", f"{git_ref}:{STATE_DIR}/{GUARD_LOCK_FILE}"],
        cwd=str(root),
        capture_output=True,
        text=True,
        check=False,
    )
    if proc.returncode != 0 or not proc.stdout.strip():
        return None
    return json.loads(proc.stdout)


def verify_guard(
    root_dir: str | Path,
    *,
    stateless: bool = False,
    allow_test_edits: bool = False,
    allow_fixture_update: bool = False,
    against_ref: str | None = None,
) -> dict[str, Any]:
    root = Path(root_dir).resolve()
    cur_tests, cur_fixtures = _collect_guard_state(root)
    violations: list[dict[str, str]] = []

    baseline: dict[str, Any] | None = None
    baseline_label = "stateless"
    if not stateless:
        if against_ref:
            baseline = _load_baseline_from_git(root, against_ref)
            baseline_label = f"git:{against_ref}"
            if baseline is None:
                violations.append({
                    "code": "MISSING_GIT_BASELINE",
                    "file": f"{STATE_DIR}/{GUARD_LOCK_FILE}",
                    "message": f"No guard-lock.json found at git ref '{against_ref}'.",
                })
        else:
            lp = root / STATE_DIR / GUARD_LOCK_FILE
            if lp.is_file():
                baseline = json.loads(lp.read_text("utf-8"))
                baseline_label = str(lp)
            else:
                violations.append({
                    "code": "MISSING_LOCKFILE",
                    "file": str(lp),
                    "message": "No guard lockfile found. Run `rust-convert guard lock .` before porting or pass `--stateless`.",
                })

    # Stateless anti-weakening checks on all current test files
    for rel, info in cur_tests.items():
        if info["weakAssertions"] > 0:
            violations.append({"code": "WEAK_ASSERTION", "file": rel, "message": f"{info['weakAssertions']} weak/laundered assertion(s) detected."})
        if info["skippedOrFocused"] > 0:
            violations.append({"code": "SKIPPED_OR_FOCUSED_TEST", "file": rel, "message": f"{info['skippedOrFocused']} skipped/focused test marker(s) detected."})
        if info["stubMacros"] > 0:
            violations.append({"code": "STUB_MACRO", "file": rel, "message": f"{info['stubMacros']} todo!/unimplemented! stub(s) detected."})
        if info["unannotatedUnsafe"] > 0:
            violations.append({"code": "UNANNOTATED_UNSAFE", "file": rel, "message": f"{info['unannotatedUnsafe']} unsafe block(s)/fn without '// SAFETY:' comment."})

    # Baseline comparison
    if baseline is not None:
        base_tests = baseline.get("tests", {})
        base_fixtures = baseline.get("fixtures", {})
        for rel, binfo in base_tests.items():
            cinfo = cur_tests.get(rel)
            if cinfo is None:
                violations.append({"code": "TEST_FILE_DELETED", "file": rel, "message": "Locked test file was deleted."})
                continue
            if not allow_test_edits and cinfo["sha256"] != binfo.get("sha256"):
                violations.append({"code": "TEST_FILE_MODIFIED", "file": rel, "message": "Locked test file hash changed."})
            if cinfo["strictAssertions"] < binfo.get("strictAssertions", 0):
                violations.append({
                    "code": "STRICT_ASSERTIONS_DROPPED",
                    "file": rel,
                    "message": f"Strict assertions dropped from {binfo.get('strictAssertions', 0)} to {cinfo['strictAssertions']}.",
                })
            if cinfo["commentedAssertions"] > binfo.get("commentedAssertions", 0):
                violations.append({
                    "code": "ASSERTION_COMMENTED_OUT",
                    "file": rel,
                    "message": f"Commented-out assertions increased from {binfo.get('commentedAssertions', 0)} to {cinfo['commentedAssertions']}.",
                })
            if cinfo["testCases"] < binfo.get("testCases", 0):
                violations.append({
                    "code": "TEST_CASES_DROPPED",
                    "file": rel,
                    "message": f"Test cases dropped from {binfo.get('testCases', 0)} to {cinfo['testCases']}.",
                })

        for rel, bval in base_fixtures.items():
            bhash = bval.get("sha256") if isinstance(bval, dict) else bval
            chash = cur_fixtures.get(rel)
            if chash is None:
                violations.append({"code": "FIXTURE_DELETED", "file": rel, "message": "Locked golden fixture was deleted."})
            elif not allow_fixture_update and bhash and chash != bhash:
                violations.append({"code": "FIXTURE_MODIFIED", "file": rel, "message": "Locked golden fixture hash changed."})

    return {
        "tool": "rust-convert",
        "version": VERSION,
        "target": str(root),
        "ok": len(violations) == 0,
        "baseline": baseline_label,
        "checkedTestFiles": len(cur_tests),
        "checkedFixtures": len(cur_fixtures),
        "violations": violations,
    }


def format_guard_terminal(res: dict[str, Any]) -> str:
    lines = [
        f"rust-convert guard verify v{res['version']}",
        f"Target: {res['target']}",
        f"Status: {'PASS' if res['ok'] else 'FAIL'} ({len(res['violations'])} violation(s))",
        f"Checked: {res['checkedTestFiles']} test file(s), {res['checkedFixtures']} golden fixture(s)",
        f"Baseline: {res['baseline']}",
    ]
    for v in res["violations"]:
        lines.append(f"  [FAIL] {v['code']} {v['file']}: {v['message']}")
    return "\n".join(lines) + "\n"
