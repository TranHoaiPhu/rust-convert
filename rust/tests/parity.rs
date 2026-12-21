use std::fs;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use rust_convert::assess::assess_repository;
use rust_convert::guard::{lock_guard, verify_guard};
use rust_convert::mcp::handle_mcp_line;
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
    assert_eq!(pass.ok, true);

    // Weakening assertion and mutating fixture both fail
    fs::write(
        &tf,
        "#[test]\nfn exact() { // assert_eq!(2 + 2, 4);\n assert_eq!(res.is_ok(), true); }\n",
    )
    .expect("weaken test");
    fs::write(&fx, b"mutated\n").expect("mutate fixture");
    let fail = verify_guard(&dir, false, true, false);
    assert_eq!(fail.ok, false);
    let has_code = |c: &str| fail.violations.iter().any(|v| v.code == c);
    assert_eq!(has_code("WEAK_ASSERTION"), true);
    assert_eq!(has_code("STRICT_ASSERTIONS_DROPPED"), true);
    assert_eq!(has_code("FIXTURE_MODIFIED"), true);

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
    assert_eq!(int64.is_match, false);
    assert_eq!(int64.diff_class, "JSON_VALUE_MISMATCH");

    let num_fmt = classify_byte_diff(br#"{"v":1.0}"#, br#"{"v":1}"#, true, "s");
    assert_eq!(num_fmt.is_match, false);
    assert_eq!(num_fmt.diff_class, "JSON_NUMERIC_FORMAT_MISMATCH");

    let ws = classify_byte_diff(br#"{"a":1}"#, br#"{ "a" : 1 }"#, true, "s");
    assert_eq!(ws.is_match, true);

    let esc = classify_byte_diff(
        br#"{"s":"\ud83d\udd25"}"#,
        "{\"s\":\"\u{1f525}\"}".as_bytes(),
        false,
        "s",
    );
    assert_eq!(esc.is_match, false);
    assert_eq!(esc.diff_class, "JSON_ASCII_ESCAPE_MISMATCH");
}

#[test]
fn memory_and_mcp_protocol_work_end_to_end() {
    let dir = make_temp_dir("rc-rs-mem");
    let (added, entry, total) = add_memory_rule(&dir, "Use IndexMap for wire order", Some("byte-parity"))
        .expect("add rule");
    assert_eq!(added, true);
    assert_eq!(entry.id, "MEM-001");
    assert_eq!(total, 1);
    assert_eq!(list_memory_rules(&dir).len(), 1);
    let (removed, rem_total) = remove_memory_rule(&dir, "MEM-001").expect("remove rule");
    assert_eq!(removed, true);
    assert_eq!(rem_total, 0);

    let init = handle_mcp_line(r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25"}}"#)
        .expect("init response");
    assert_eq!(init.contains(VERSION), true);
    assert_eq!(init.contains("2025-11-25"), true);

    let list = handle_mcp_line(r#"{"jsonrpc":"2.0","id":2,"method":"tools/list"}"#)
        .expect("list response");
    assert_eq!(list.contains("assess_rust_portability"), true);
    assert_eq!(list.contains("verify_test_guard"), true);

    let _ = fs::remove_dir_all(&dir);
}
