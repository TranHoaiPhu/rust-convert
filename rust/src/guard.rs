use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use crate::assess::{detect_language, is_test_path, strip_code_noise};
use crate::json_tok::{
    extract_json_object_keys, extract_json_raw_field, extract_json_string_field, json_escape,
};
use crate::sha256::sha256_hex;
use crate::VERSION;

const STATE_DIR: &str = ".rust-convert";
const LOCK_FILE: &str = "guard-lock.json";
const IGNORE_DIRS: &[&str] = &[
    ".git", ".rust-convert", "node_modules", "target", "dist", "build", ".venv", "venv", "__pycache__", "vendor",
];
const FIXTURE_DIRS: &[&str] = &["fixtures", "fixture", "golden", "goldens", "snapshots", "__snapshots__", "testdata"];
const FIXTURE_EXTS: &[&str] = &["json", "jsonl", "golden", "snap", "csv", "xml", "bin", "txt"];

#[derive(Debug, Clone)]
pub struct TestFileStats {
    pub rel_path: String,
    pub sha256: String,
    pub strict_assertions: usize,
    pub weak_assertions: usize,
    pub skipped_or_focused: usize,
    pub stub_macros: usize,
    pub commented_assertions: usize,
    pub unannotated_unsafe: usize,
}

#[derive(Debug, Clone)]
pub struct GuardViolation {
    pub code: String,
    pub file: String,
    pub message: String,
}

#[derive(Debug, Clone)]
pub struct GuardLockSummary {
    pub lock_path: String,
    pub test_files: usize,
    pub strict_assertions: usize,
    pub weak_assertions: usize,
    pub fixture_count: usize,
}

#[derive(Debug, Clone)]
pub struct GuardVerifyReport {
    pub ok: bool,
    pub target: String,
    pub baseline: String,
    pub checked_test_files: usize,
    pub checked_fixtures: usize,
    pub violations: Vec<GuardViolation>,
}

fn is_fixture(rel: &str, path: &Path) -> bool {
    let ext = path.extension().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase();
    if matches!(ext.as_str(), "golden" | "snap") {
        return true;
    }
    let low = rel.to_ascii_lowercase();
    let parts: Vec<&str> = low.split('/').collect();
    parts.len() > 1
        && parts[..parts.len() - 1].iter().any(|p| FIXTURE_DIRS.contains(p))
        && FIXTURE_EXTS.contains(&ext.as_str())
}

fn hash_fixture(path: &Path) -> Option<String> {
    let raw = fs::read(path).ok()?;
    let check_len = raw.len().min(4096);
    if raw[..check_len].contains(&0) {
        return Some(sha256_hex(&raw));
    }
    let mut normalized = Vec::with_capacity(raw.len());
    let mut i = 0;
    while i < raw.len() {
        if raw[i] == b'\r' && i + 1 < raw.len() && raw[i + 1] == b'\n' {
            normalized.push(b'\n');
            i += 2;
        } else {
            normalized.push(raw[i]);
            i += 1;
        }
    }
    Some(sha256_hex(&normalized))
}

fn inspect_test_file(rel: &str, path: &Path, lang: &str) -> Option<TestFileStats> {
    let raw = fs::read_to_string(path).ok()?;
    let norm = raw.replace("\r\n", "\n");
    let code = strip_code_noise(&norm, lang, false);
    let lines: Vec<&str> = norm.lines().collect();
    let code_lines: Vec<&str> = code.lines().collect();

    let mut strict = 0usize;
    let mut weak = 0usize;
    let mut skipped = 0usize;
    let mut stubs = 0usize;
    let mut unannotated_unsafe = 0usize;

    for (idx, line) in code_lines.iter().enumerate() {
        let t = line.trim();
        let is_weak_line = (t.contains("assert!(") && (t.contains(".is_ok()") || t.contains(".is_some()") || t.contains("assert!(true)")))
            || (t.contains("assert_eq!(") && (t.contains(".is_ok(), true") || t.contains("true, ") && t.contains(".is_ok()")))
            || t.contains("assert.ok(true)")
            || t == "assert True"
            || t.contains("assert True #");
        if is_weak_line {
            weak += 1;
        } else if t.contains("assert_eq!(")
            || t.contains("assert_ne!(")
            || t.contains("assert.strictEqual(")
            || t.contains("assert.deepStrictEqual(")
            || t.contains("assert.equal(")
            || t.contains("assert.deepEqual(")
            || t.contains("assertEqual(")
            || (t.starts_with("assert ") && (t.contains("==") || t.contains("!=") || t.contains("<=") || t.contains(">=")))
            || t.contains(".toEqual(")
            || t.contains(".toStrictEqual(")
            || t.contains(".toBe(")
        {
            strict += 1;
        }
        if t.contains("#[ignore")
            || t.contains("#[cfg(any())]")
            || t.contains("@pytest.mark.skip")
            || t.contains("@pytest.mark.xfail")
            || t.contains("@unittest.skip")
            || t.contains(".skip(")
            || t.contains(".only(")
        {
            skipped += 1;
        }
        if t.contains("todo!(") || t.contains("unimplemented!(") {
            stubs += 1;
        }
        if lang == "rust" && (t.contains("unsafe {") || t.contains("unsafe fn ")) {
            let start = idx.saturating_sub(3);
            let ctx = lines[start..=idx].join("\n");
            if !ctx.contains("SAFETY:") {
                unannotated_unsafe += 1;
            }
        }
    }

    let commented_assertions = lines
        .iter()
        .filter(|l| {
            let t = l.trim();
            (t.starts_with("//") || t.starts_with('#'))
                && (t.contains("assert_eq!") || t.contains("assert_ne!") || t.contains("assert.") || t.contains("assert "))
        })
        .count();

    Some(TestFileStats {
        rel_path: rel.to_string(),
        sha256: sha256_hex(norm.as_bytes()),
        strict_assertions: strict,
        weak_assertions: weak,
        skipped_or_focused: skipped,
        stub_macros: stubs,
        commented_assertions,
        unannotated_unsafe,
    })
}

fn collect_state(
    cur: &Path,
    rel_dir: &str,
    tests: &mut BTreeMap<String, TestFileStats>,
    fixtures: &mut BTreeMap<String, String>,
) {
    let Ok(rd) = fs::read_dir(cur) else {
        return;
    };
    let mut entries: Vec<PathBuf> = rd.filter_map(|e| e.ok().map(|x| x.path())).collect();
    entries.sort();
    for path in entries {
        let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        let rel = if rel_dir.is_empty() {
            name.to_string()
        } else {
            format!("{rel_dir}/{name}")
        };
        if path.is_dir() {
            if IGNORE_DIRS.contains(&name) {
                continue;
            }
            collect_state(&path, &rel, tests, fixtures);
        } else if path.is_file() {
            if is_fixture(&rel, &path) {
                if let Some(h) = hash_fixture(&path) {
                    fixtures.insert(rel, h);
                }
                continue;
            }
            if let Some(lang) = detect_language(&path) {
                if lang != "ui" && is_test_path(&rel) {
                    if let Some(st) = inspect_test_file(&rel, &path, lang) {
                        tests.insert(rel, st);
                    }
                }
            }
        }
    }
}

pub fn lock_guard(root_dir: &Path) -> Result<GuardLockSummary, String> {
    let root = fs::canonicalize(root_dir).unwrap_or_else(|_| root_dir.to_path_buf());
    let mut tests = BTreeMap::new();
    let mut fixtures = BTreeMap::new();
    collect_state(&root, "", &mut tests, &mut fixtures);

    let dir = root.join(STATE_DIR);
    fs::create_dir_all(&dir).map_err(|e| format!("Failed creating .rust-convert: {e}"))?;
    let lock_path = dir.join(LOCK_FILE);

    let tests_json = tests
        .iter()
        .map(|(k, v)| {
            format!(
                r#"{}:{{"sha256":{},"strictAssertions":{},"commentedAssertions":{}}}"#,
                json_escape(k),
                json_escape(&v.sha256),
                v.strict_assertions,
                v.commented_assertions
            )
        })
        .collect::<Vec<_>>()
        .join(",");
    let fix_json = fixtures
        .iter()
        .map(|(k, h)| format!("{}:{}", json_escape(k), json_escape(h)))
        .collect::<Vec<_>>()
        .join(",");
    let payload = format!(
        r#"{{"version":{},"tests":{{{}}},"fixtures":{{{}}}}}"#,
        json_escape(VERSION),
        tests_json,
        fix_json
    );
    fs::write(&lock_path, format!("{payload}\n")).map_err(|e| format!("Failed writing lockfile: {e}"))?;

    Ok(GuardLockSummary {
        lock_path: lock_path.display().to_string(),
        test_files: tests.len(),
        strict_assertions: tests.values().map(|v| v.strict_assertions).sum(),
        weak_assertions: tests.values().map(|v| v.weak_assertions).sum(),
        fixture_count: fixtures.len(),
    })
}

#[derive(Debug, Clone, Default)]
pub struct GuardVerifyOptions<'a> {
    pub stateless: bool,
    pub allow_test_edits: bool,
    pub allow_fixture_update: bool,
    pub against_ref: Option<&'a str>,
}

fn load_lock_from_git(root: &Path, git_ref: &str) -> Result<String, String> {
    let spec = format!("{git_ref}:{STATE_DIR}/{LOCK_FILE}");
    let out = Command::new("git")
        .args(["show", &spec])
        .current_dir(root)
        .output()
        .map_err(|e| format!("Failed invoking git show {spec}: {e}"))?;
    if !out.status.success() {
        return Err(format!(
            "No {STATE_DIR}/{LOCK_FILE} found at git ref '{git_ref}'."
        ));
    }
    String::from_utf8(out.stdout).map_err(|e| format!("Invalid UTF-8 in git lockfile: {e}"))
}

pub fn verify_guard(
    root_dir: &Path,
    stateless: bool,
    allow_test_edits: bool,
    allow_fixture_update: bool,
) -> GuardVerifyReport {
    verify_guard_with_options(
        root_dir,
        GuardVerifyOptions {
            stateless,
            allow_test_edits,
            allow_fixture_update,
            against_ref: None,
        },
    )
}

pub fn verify_guard_with_options(
    root_dir: &Path,
    opts: GuardVerifyOptions<'_>,
) -> GuardVerifyReport {
    let root = fs::canonicalize(root_dir).unwrap_or_else(|_| root_dir.to_path_buf());
    let mut cur_tests = BTreeMap::new();
    let mut cur_fixtures = BTreeMap::new();
    collect_state(&root, "", &mut cur_tests, &mut cur_fixtures);

    let mut violations = Vec::new();
    for (rel, st) in &cur_tests {
        if st.weak_assertions > 0 {
            violations.push(GuardViolation {
                code: "WEAK_ASSERTION".into(),
                file: rel.clone(),
                message: format!("{} weak or laundered assertion(s) detected.", st.weak_assertions),
            });
        }
        if st.skipped_or_focused > 0 {
            violations.push(GuardViolation {
                code: "SKIPPED_OR_FOCUSED_TEST".into(),
                file: rel.clone(),
                message: format!("{} skipped or focused test marker(s) detected.", st.skipped_or_focused),
            });
        }
        if st.stub_macros > 0 {
            violations.push(GuardViolation {
                code: "STUB_MACRO".into(),
                file: rel.clone(),
                message: format!("{} todo!/unimplemented! macro(s) detected.", st.stub_macros),
            });
        }
        if st.unannotated_unsafe > 0 {
            violations.push(GuardViolation {
                code: "UNANNOTATED_UNSAFE".into(),
                file: rel.clone(),
                message: format!("{} unsafe block(s) without SAFETY comment.", st.unannotated_unsafe),
            });
        }
    }

    let mut baseline = "stateless".to_string();
    if !opts.stateless {
        let loaded = if let Some(git_ref) = opts.against_ref {
            baseline = format!("git:{git_ref}");
            load_lock_from_git(&root, git_ref).map_err(|msg| ("MISSING_GIT_BASELINE", msg))
        } else {
            let lp = root.join(STATE_DIR).join(LOCK_FILE);
            baseline = lp.display().to_string();
            fs::read_to_string(&lp).map_err(|_| {
                (
                    "MISSING_LOCKFILE",
                    "No guard-lock.json found. Run `rust-convert guard lock .` first or pass --stateless.".to_string(),
                )
            })
        };

        match loaded {
            Err((code, msg)) => {
                violations.push(GuardViolation {
                    code: code.into(),
                    file: baseline.clone(),
                    message: msg,
                });
            }
            Ok(raw) => {
                if let Some(tests_obj) = extract_json_raw_field(&raw, "tests") {
                    for rel in extract_json_object_keys(&tests_obj) {
                        let Some(entry_raw) = extract_json_raw_field(&tests_obj, &rel) else {
                            continue;
                        };
                        let Some(cur) = cur_tests.get(&rel) else {
                            violations.push(GuardViolation {
                                code: "TEST_FILE_DELETED".into(),
                                file: rel,
                                message: "Locked test file was deleted.".into(),
                            });
                            continue;
                        };
                        let base_hash = extract_json_string_field(&entry_raw, "sha256").unwrap_or_default();
                        let base_strict: usize = extract_json_raw_field(&entry_raw, "strictAssertions")
                            .and_then(|s| s.parse().ok())
                            .unwrap_or(0);
                        let base_cmt: usize = extract_json_raw_field(&entry_raw, "commentedAssertions")
                            .and_then(|s| s.parse().ok())
                            .unwrap_or(0);
                        if !opts.allow_test_edits && !base_hash.is_empty() && cur.sha256 != base_hash {
                            violations.push(GuardViolation {
                                code: "TEST_FILE_MODIFIED".into(),
                                file: rel.clone(),
                                message: "Locked test file hash changed.".into(),
                            });
                        }
                        if cur.strict_assertions < base_strict {
                            violations.push(GuardViolation {
                                code: "STRICT_ASSERTIONS_DROPPED".into(),
                                file: rel.clone(),
                                message: format!("Strict assertions dropped from {base_strict} to {}.", cur.strict_assertions),
                            });
                        }
                        if cur.commented_assertions > base_cmt {
                            violations.push(GuardViolation {
                                code: "ASSERTION_COMMENTED_OUT".into(),
                                file: rel,
                                message: format!("Commented assertions increased from {base_cmt} to {}.", cur.commented_assertions),
                            });
                        }
                    }
                }
                if let Some(fix_obj) = extract_json_raw_field(&raw, "fixtures") {
                    for rel in extract_json_object_keys(&fix_obj) {
                        let bhash = extract_json_string_field(&fix_obj, &rel).or_else(|| {
                            extract_json_raw_field(&fix_obj, &rel)
                                .and_then(|obj| extract_json_string_field(&obj, "sha256"))
                        });
                        let Some(bhash) = bhash else {
                            continue;
                        };
                        let Some(chash) = cur_fixtures.get(&rel) else {
                            violations.push(GuardViolation {
                                code: "FIXTURE_DELETED".into(),
                                file: rel,
                                message: "Locked golden fixture was deleted.".into(),
                            });
                            continue;
                        };
                        if !opts.allow_fixture_update && *chash != bhash {
                            violations.push(GuardViolation {
                                code: "FIXTURE_MODIFIED".into(),
                                file: rel,
                                message: "Locked golden fixture hash changed.".into(),
                            });
                        }
                    }
                }
            }
        }
    }

    GuardVerifyReport {
        ok: violations.is_empty(),
        target: root.display().to_string(),
        baseline,
        checked_test_files: cur_tests.len(),
        checked_fixtures: cur_fixtures.len(),
        violations,
    }
}

pub fn format_lock_json(s: &GuardLockSummary) -> String {
    format!(
        r#"{{"tool":"rust-convert","version":{},"lockPath":{},"testFiles":{},"strictAssertions":{},"weakAssertions":{},"fixtureCount":{}}}"#,
        json_escape(VERSION),
        json_escape(&s.lock_path),
        s.test_files,
        s.strict_assertions,
        s.weak_assertions,
        s.fixture_count
    )
}

pub fn format_guard_json(r: &GuardVerifyReport) -> String {
    let viols = r
        .violations
        .iter()
        .map(|v| {
            format!(
                r#"{{"code":{},"file":{},"message":{}}}"#,
                json_escape(&v.code),
                json_escape(&v.file),
                json_escape(&v.message)
            )
        })
        .collect::<Vec<_>>()
        .join(",");
    format!(
        r#"{{"tool":"rust-convert","version":{},"target":{},"ok":{},"baseline":{},"checkedTestFiles":{},"checkedFixtures":{},"violations":[{}]}}"#,
        json_escape(VERSION),
        json_escape(&r.target),
        if r.ok { "true" } else { "false" },
        json_escape(&r.baseline),
        r.checked_test_files,
        r.checked_fixtures,
        viols
    )
}

pub fn format_guard_terminal(r: &GuardVerifyReport) -> String {
    let mut out = format!(
        "rust-convert guard verify v{VERSION}\nTarget: {}\nStatus: {} ({} violation(s))\nChecked: {} test file(s), {} golden fixture(s)\nBaseline: {}\n",
        r.target,
        if r.ok { "PASS" } else { "FAIL" },
        r.violations.len(),
        r.checked_test_files,
        r.checked_fixtures,
        r.baseline
    );
    for v in &r.violations {
        out.push_str(&format!("  [FAIL] {} {}: {}\n", v.code, v.file, v.message));
    }
    out
}
