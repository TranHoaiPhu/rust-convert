use std::fs;
use std::io::Cursor;
use std::path::PathBuf;
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};

use rust_convert::assess::assess_repository;
use rust_convert::guard::{
    format_guard_json, lock_guard, verify_guard, verify_guard_with_options, GuardVerifyOptions,
};
use rust_convert::mcp::{handle_mcp_line, serve_stdio_streams};
use rust_convert::memory::{add_memory_rule, list_memory_rules, remove_memory_rule};
use rust_convert::oracle::classify_byte_diff;
use rust_convert::VERSION;

fn make_temp_dir(prefix: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let dir = std::env::temp_dir().join(format!("{prefix}-{}-{nanos}", std::process::id()));
    fs::create_dir_all(&dir).expect("create temp dir");
    dir
}

#[test]
fn assess_matches_polyglot_service_verdicts() {
    let example = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("repo root")
        .join("examples")
        .join("polyglot-service");
    let report = assess_repository(&example);
    assert_eq!(report.recommendation, "selective-migration");
    assert_eq!(report.port_hot_path, 1);
    assert_eq!(report.port_batch_ffi, 2);
    assert_eq!(report.keep_in_host, 2);
    assert_eq!(report.blocked, 1);

    let verdict_of = |id: &str| {
        report
            .units
            .iter()
            .find(|u| u.id == id)
            .map(|u| u.verdict.as_str())
            .unwrap_or("")
    };
    assert_eq!(verdict_of("src/stream_router"), "port-hot-path");
    assert_eq!(verdict_of("src/batch_packer"), "port-batch-ffi");
    assert_eq!(verdict_of("src/text_codec"), "port-batch-ffi");
    assert_eq!(verdict_of("src/embeddings"), "keep-in-host");
    assert_eq!(verdict_of("src/db"), "keep-in-host");
    assert_eq!(verdict_of("src/plugins"), "blocked");
}

#[test]
fn guard_catches_weakening_and_preserves_crlf_fixture_parity() {
    let dir = make_temp_dir("rc-rs-guard");
    let tests_dir = dir.join("tests");
    let fix_dir = dir.join("fixtures");
    fs::create_dir_all(&tests_dir).expect("tests dir");
    fs::create_dir_all(&fix_dir).expect("fixtures dir");

    let tf = tests_dir.join("codec_test.rs");
    let fx = fix_dir.join("sample.golden");
    fs::write(&tf, "#[test]\nfn exact() { assert_eq!(2 + 2, 4); }\n").expect("write test");
    fs::write(&fx, b"a\r\nb\r\n").expect("write fixture");

    let locked = lock_guard(&dir).expect("lock guard");
    assert_eq!(locked.strict_assertions, 1);
    assert_eq!(locked.fixture_count, 1);

    // CRLF -> LF fixture normalization passes
    fs::write(&fx, b"a\nb\n").expect("write lf fixture");
    let pass = verify_guard(&dir, false, false, false);
    assert!(pass.ok);

    // Weakening assertion and mutating fixture both fail
    fs::write(
        &tf,
        "#[test]\nfn exact() { // assert_eq!(2 + 2, 4);\n assert_eq!(res.is_ok(), true); }\n",
    )
    .expect("weaken test");
    fs::write(&fx, b"mutated\n").expect("mutate fixture");
    let fail = verify_guard(&dir, false, true, false);
    assert!(!fail.ok);
    let has_code = |c: &str| fail.violations.iter().any(|v| v.code == c);
    assert!(has_code("WEAK_ASSERTION"));
    assert!(has_code("STRICT_ASSERTIONS_DROPPED"));
    assert!(has_code("FIXTURE_MODIFIED"));

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn oracle_preserves_int64_float_lexeme_and_ascii_escape() {
    let int64 = classify_byte_diff(
        br#"{"id":9007199254740993}"#,
        br#"{"id":9007199254740992}"#,
        true,
        "s",
    );
    assert!(!int64.is_match);
    assert_eq!(int64.diff_class, "JSON_VALUE_MISMATCH");

    let num_fmt = classify_byte_diff(br#"{"v":1.0}"#, br#"{"v":1}"#, true, "s");
    assert!(!num_fmt.is_match);
    assert_eq!(num_fmt.diff_class, "JSON_NUMERIC_FORMAT_MISMATCH");

    let ws = classify_byte_diff(br#"{"a":1}"#, br#"{ "a" : 1 }"#, true, "s");
    assert!(ws.is_match);

    let esc = classify_byte_diff(
        br#"{"s":"\ud83d\udd25"}"#,
        "{\"s\":\"\u{1f525}\"}".as_bytes(),
        false,
        "s",
    );
    assert!(!esc.is_match);
    assert_eq!(esc.diff_class, "JSON_ASCII_ESCAPE_MISMATCH");
}

#[test]
fn memory_and_mcp_protocol_work_end_to_end() {
    let dir = make_temp_dir("rc-rs-mem");
    let (added, entry, total) = add_memory_rule(&dir, "Use IndexMap for wire order", Some("byte-parity"))
        .expect("add rule");
    assert!(added);
    assert_eq!(entry.id, "MEM-001");
    assert_eq!(total, 1);
    assert_eq!(list_memory_rules(&dir).len(), 1);
    let (removed, rem_total) = remove_memory_rule(&dir, "MEM-001").expect("remove rule");
    assert!(removed);
    assert_eq!(rem_total, 0);

    let init = handle_mcp_line(r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25"}}"#)
        .expect("init response");
    assert!(init.contains(VERSION));
    assert!(init.contains("2025-11-25"));

    let list = handle_mcp_line(r#"{"jsonrpc":"2.0","id":2,"method":"tools/list"}"#)
        .expect("list response");
    assert!(list.contains("assess_rust_portability"));
    assert!(list.contains("verify_test_guard"));
    assert!(list.contains("readOnlyHint"));

    // Verify Content-Length and NDJSON framing on serve_stdio_streams
    let ping_req = r#"{"jsonrpc":"2.0","id":9,"method":"ping"}"#;
    let framed_in = format!("Content-Length: {}\r\n\r\n{}", ping_req.len(), ping_req);
    let mut reader = Cursor::new(framed_in.as_bytes());
    let mut out = Vec::new();
    assert_eq!(serve_stdio_streams(&mut reader, &mut out), 0);
    let out_str = String::from_utf8(out).expect("utf8 output");
    assert!(out_str.starts_with("Content-Length: "));
    assert!(out_str.contains(r#""id":9"#));

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn guard_detects_deletions_node_lockfile_and_git_against_ref() {
    let dir = make_temp_dir("rc-rs-git-guard");
    let tests_dir = dir.join("tests");
    let fix_dir = dir.join("fixtures");
    fs::create_dir_all(&tests_dir).expect("tests dir");
    fs::create_dir_all(&fix_dir).expect("fixtures dir");

    let tf = tests_dir.join("parity_test.rs");
    let fx = fix_dir.join("case.golden");
    fs::write(&tf, "#[test]\nfn strict_case() { assert_eq!(10, 10); }\n").expect("write test");
    fs::write(&fx, b"ok\n").expect("write fixture");

    // 1) Node-schema lockfile with object fixture metadata
    let locked = lock_guard(&dir).expect("lock");
    assert_eq!(locked.fixture_count, 1);
    let lock_path = dir.join(".rust-convert").join("guard-lock.json");
    let raw_lock = fs::read_to_string(&lock_path).expect("read lock");
    let node_style_lock = raw_lock.replace(
        r#""fixtures":{"fixtures/case.golden":""#,
        r#""fixtures":{"fixtures/case.golden":{"bytes":3,"sha256":""#,
    ).replace(r#""}}"#, r#""}}}"#);
    fs::write(&lock_path, node_style_lock).expect("write node-style lock");

    let pass_node_lock = verify_guard(&dir, false, false, false);
    assert!(pass_node_lock.ok, "violations: {:?}", pass_node_lock.violations);

    // 2) Deleting locked test and golden fixture must FAIL even when allow_fixture_update=true
    fs::remove_file(&tf).expect("delete test");
    fs::remove_file(&fx).expect("delete fixture");
    let del_rep = verify_guard(&dir, false, true, true);
    assert!(!del_rep.ok);
    assert!(del_rep.violations.iter().any(|v| v.code == "TEST_FILE_DELETED"));
    assert!(del_rep.violations.iter().any(|v| v.code == "FIXTURE_DELETED"));
    let json_rep = format_guard_json(&del_rep);
    assert!(json_rep.contains("TEST_FILE_DELETED"));

    // 3) --against HEAD defeats self-relocking after weakening
    fs::write(&tf, "#[test]\nfn strict_case() { assert_eq!(2 + 3, 5); }\n").expect("restore test");
    fs::write(&fx, b"ok\n").expect("restore fixture");
    lock_guard(&dir).expect("relock clean");

    let git_ok = Command::new("git").args(["init"]).current_dir(&dir).status().map(|s| s.success()).unwrap_or(false);
    if git_ok {
        let _ = Command::new("git").args(["config", "user.email", "ci@example.com"]).current_dir(&dir).status();
        let _ = Command::new("git").args(["config", "user.name", "CI"]).current_dir(&dir).status();
        let _ = Command::new("git").args(["add", "-A"]).current_dir(&dir).status();
        let committed = Command::new("git")
            .args(["commit", "-m", "baseline"])
            .current_dir(&dir)
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        if committed {
            fs::write(&tf, "#[test]\nfn strict_case() { assert!(Ok::<i32, ()>(5).is_ok()); }\n").expect("weaken");
            lock_guard(&dir).expect("self relock");
            let anchored = verify_guard_with_options(
                &dir,
                GuardVerifyOptions {
                    stateless: false,
                    allow_test_edits: false,
                    allow_fixture_update: false,
                    against_ref: Some("HEAD"),
                },
            );
            assert!(!anchored.ok);
            assert!(anchored.violations.iter().any(|v| v.code == "STRICT_ASSERTIONS_DROPPED"));
            assert!(anchored.violations.iter().any(|v| v.code == "WEAK_ASSERTION"));
        }
    }

    let _ = fs::remove_dir_all(&dir);
}
