use std::collections::BTreeMap;
use std::fs;
use std::io::Write;
use std::path::Path;
use std::process::{Command, Stdio};

use crate::json_tok::{extract_json_string_field, json_escape, tokenize_json, unescape_json_string, JsonToken};
use crate::sha256::sha256_hex;
use crate::VERSION;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StderrMode {
    Exact,
    Ignore,
    Normalized,
}

impl StderrMode {
    pub fn parse(raw: &str) -> Result<Self, String> {
        match raw {
            "exact" => Ok(Self::Exact),
            "ignore" => Ok(Self::Ignore),
            "normalized" => Ok(Self::Normalized),
            other => Err(format!("Invalid --stderr mode \"{other}\". Expected exact, ignore, or normalized.")),
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct CliOracleOptions {
    pub redact: bool,
    pub ignore_json_whitespace: bool,
    pub stderr_mode: StderrMode,
    pub repeat: usize,
}

impl Default for CliOracleOptions {
    fn default() -> Self {
        Self {
            redact: false,
            ignore_json_whitespace: false,
            stderr_mode: StderrMode::Exact,
            repeat: 1,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ByteDiffResult {
    pub is_match: bool,
    pub diff_class: &'static str,
    pub first_diff_byte: isize,
    pub baseline_hash: String,
    pub candidate_hash: String,
}

#[derive(Debug, Clone)]
pub struct OracleReport {
    pub ok: bool,
    pub redacted: bool,
    pub total_cases: usize,
    pub passed_cases: usize,
    pub clusters: BTreeMap<String, usize>,
}

fn first_diff_byte(a: &[u8], b: &[u8]) -> isize {
    let lim = a.len().min(b.len());
    for i in 0..lim {
        if a[i] != b[i] {
            return i as isize;
        }
    }
    if a.len() == b.len() {
        -1
    } else {
        lim as isize
    }
}

pub fn classify_byte_diff(
    baseline: &[u8],
    candidate: &[u8],
    ignore_json_whitespace: bool,
    salt: &str,
) -> ByteDiffResult {
    let salted = |bytes: &[u8]| {
        let mut buf = Vec::with_capacity(salt.len() + 1 + bytes.len());
        buf.extend_from_slice(salt.as_bytes());
        buf.push(b':');
        buf.extend_from_slice(bytes);
        sha256_hex(&buf)[..16].to_string()
    };

    if baseline == candidate {
        return ByteDiffResult {
            is_match: true,
            diff_class: "EXACT_MATCH",
            first_diff_byte: -1,
            baseline_hash: salted(baseline),
            candidate_hash: salted(candidate),
        };
    }

    let fdb = first_diff_byte(baseline, candidate);
    let b_hash = salted(baseline);
    let c_hash = salted(candidate);

    let (Ok(bt), Ok(ct)) = (std::str::from_utf8(baseline), std::str::from_utf8(candidate)) else {
        return ByteDiffResult { is_match: false, diff_class: "RAW_BYTE_MISMATCH", first_diff_byte: fdb, baseline_hash: b_hash, candidate_hash: c_hash };
    };

    let (Some(b_toks), Some(c_toks)) = (tokenize_json(bt), tokenize_json(ct)) else {
        return ByteDiffResult { is_match: false, diff_class: "RAW_BYTE_MISMATCH", first_diff_byte: fdb, baseline_hash: b_hash, candidate_hash: c_hash };
    };

    if b_toks == c_toks {
        return ByteDiffResult {
            is_match: ignore_json_whitespace,
            diff_class: "JSON_WHITESPACE_MISMATCH",
            first_diff_byte: fdb,
            baseline_hash: b_hash,
            candidate_hash: c_hash,
        };
    }

    if b_toks.len() == c_toks.len() {
        let mut only_str_escape = true;
        let mut has_str_diff = false;
        let mut only_num_fmt = true;
        let mut has_num_diff = false;
        for (x, y) in b_toks.iter().zip(c_toks.iter()) {
            if x == y {
                continue;
            }
            match (x, y) {
                (JsonToken::Str(bs), JsonToken::Str(cs))
                    if unescape_json_string(bs) == unescape_json_string(cs) =>
                {
                    has_str_diff = true;
                    only_num_fmt = false;
                }
                (JsonToken::Number(bn), JsonToken::Number(cn)) => {
                    has_num_diff = true;
                    only_str_escape = false;
                    let has_float = bn.contains('.') || cn.contains('.') || bn.contains('e') || cn.contains('e');
                    if !has_float {
                        only_num_fmt = false;
                    }
                }
                _ => {
                    only_str_escape = false;
                    only_num_fmt = false;
                }
            }
        }
        if has_str_diff && only_str_escape {
            return ByteDiffResult { is_match: false, diff_class: "JSON_ASCII_ESCAPE_MISMATCH", first_diff_byte: fdb, baseline_hash: b_hash, candidate_hash: c_hash };
        }
        if has_num_diff && only_num_fmt {
            return ByteDiffResult { is_match: false, diff_class: "JSON_NUMERIC_FORMAT_MISMATCH", first_diff_byte: fdb, baseline_hash: b_hash, candidate_hash: c_hash };
        }
    }

    ByteDiffResult { is_match: false, diff_class: "JSON_VALUE_MISMATCH", first_diff_byte: fdb, baseline_hash: b_hash, candidate_hash: c_hash }
}

pub fn split_command(cmd: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut quote: Option<char> = None;
    for ch in cmd.chars() {
        match quote {
            Some(q) if ch == q => quote = None,
            Some(_) => cur.push(ch),
            None if ch == '"' || ch == '\'' => quote = Some(ch),
            None if ch.is_whitespace() => {
                if !cur.is_empty() {
                    out.push(std::mem::take(&mut cur));
                }
            }
            None => cur.push(ch),
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

fn run_cmd(argv: &[String], input: &[u8]) -> Result<(i32, Vec<u8>, Vec<u8>), String> {
    let Some((prog, args)) = argv.split_first() else {
        return Err("Empty command".into());
    };
    let mut child = Command::new(prog)
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Spawn failed: {e}"))?;
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(input);
    }
    let output = child.wait_with_output().map_err(|e| format!("Wait failed: {e}"))?;
    Ok((output.status.code().unwrap_or(-1), output.stdout, output.stderr))
}

fn stderr_matches(a: &[u8], b: &[u8], mode: StderrMode) -> bool {
    match mode {
        StderrMode::Ignore => true,
        StderrMode::Exact => a == b,
        StderrMode::Normalized => {
            let norm = |bytes: &[u8]| {
                String::from_utf8_lossy(bytes)
                    .replace("\r\n", "\n")
                    .split_whitespace()
                    .collect::<Vec<_>>()
                    .join(" ")
            };
            norm(a) == norm(b)
        }
    }
}

pub fn run_cli_oracle(
    baseline_cmd: &str,
    candidate_cmd: &str,
    cases_path: &Path,
    redact: bool,
    ignore_json_whitespace: bool,
) -> Result<OracleReport, String> {
    run_cli_oracle_with_options(
        baseline_cmd,
        candidate_cmd,
        cases_path,
        CliOracleOptions {
            redact,
            ignore_json_whitespace,
            stderr_mode: StderrMode::Exact,
            repeat: 1,
        },
    )
}

pub fn run_cli_oracle_with_options(
    baseline_cmd: &str,
    candidate_cmd: &str,
    cases_path: &Path,
    opts: CliOracleOptions,
) -> Result<OracleReport, String> {
    let raw = fs::read_to_string(cases_path).map_err(|e| format!("Failed reading cases: {e}"))?;
    let base_argv = split_command(baseline_cmd);
    let cand_argv = split_command(candidate_cmd);
    let repeat = opts.repeat.max(1);
    let mut total = 0usize;
    let mut passed = 0usize;
    let mut clusters: BTreeMap<String, usize> = BTreeMap::new();

    for (idx, line) in raw.lines().enumerate() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if tokenize_json(trimmed).is_none() {
            return Err(format!("Invalid JSON on line {}", idx + 1));
        }
        total += 1;
        let input = extract_json_string_field(trimmed, "input").unwrap_or_default();
        let mut b_res = Err("Not executed".to_string());
        let mut c_res = Err("Not executed".to_string());
        for _ in 0..repeat {
            b_res = run_cmd(&base_argv, input.as_bytes());
            c_res = run_cmd(&cand_argv, input.as_bytes());
        }
        match (b_res, c_res) {
            (Ok((b_rc, b_out, b_err)), Ok((c_rc, c_out, c_err))) => {
                if b_rc != c_rc {
                    *clusters.entry(format!("EXIT_CODE_MISMATCH:{b_rc}_VS_{c_rc}")).or_insert(0) += 1;
                } else if !stderr_matches(&b_err, &c_err, opts.stderr_mode) {
                    *clusters.entry("STDERR_MISMATCH".into()).or_insert(0) += 1;
                } else {
                    let diff = classify_byte_diff(&b_out, &c_out, opts.ignore_json_whitespace, "rust-convert");
                    if diff.is_match {
                        passed += 1;
                    } else {
                        *clusters.entry(diff.diff_class.to_string()).or_insert(0) += 1;
                    }
                }
            }
            _ => {
                *clusters.entry("EXEC_ERROR".into()).or_insert(0) += 1;
            }
        }
    }

    Ok(OracleReport { ok: passed == total, redacted: opts.redact, total_cases: total, passed_cases: passed, clusters })
}

pub fn format_oracle_json(r: &OracleReport) -> String {
    let clusters_json = r
        .clusters
        .iter()
        .map(|(k, v)| format!("{}:{v}", json_escape(k)))
        .collect::<Vec<_>>()
        .join(",");
    format!(
        r#"{{"tool":"rust-convert","version":{},"mode":"cli","ok":{},"redacted":{},"totalCases":{},"passedCases":{},"clusters":{{{}}}}}"#,
        json_escape(VERSION),
        if r.ok { "true" } else { "false" },
        if r.redacted { "true" } else { "false" },
        r.total_cases,
        r.passed_cases,
        clusters_json
    )
}

pub fn format_oracle_terminal(r: &OracleReport) -> String {
    let pct = if r.total_cases == 0 {
        100.0
    } else {
        ((r.passed_cases as f64 / r.total_cases as f64) * 10000.0).round() / 100.0
    };
    let mut out = format!(
        "rust-convert oracle (cli) v{VERSION}\nResult: {} | Parity: {}/{} ({pct}%)\n",
        if r.ok { "PASS" } else { "FAIL" },
        r.passed_cases,
        r.total_cases
    );
    for (cls, cnt) in &r.clusters {
        out.push_str(&format!("  [{cls}] count={cnt}\n"));
    }
    out
}
