use std::io::{self, BufRead, Write};
use std::path::Path;

use crate::assess::{assess_repository, format_assess_terminal, format_plan_markdown};
use crate::guard::{format_guard_terminal, verify_guard};
use crate::json_tok::{extract_json_raw_field, extract_json_string_field, json_escape};
use crate::memory::{add_memory_rule, list_memory_rules, remove_memory_rule};
use crate::oracle::{format_oracle_terminal, run_cli_oracle};
use crate::VERSION;

const SUPPORTED_VERSIONS: &[&str] = &["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const DEFAULT_VERSION: &str = "2025-06-18";

const TOOLS_JSON: &str = r#"[
  {"name":"assess_rust_portability","description":"Analyze a repository across 11 languages and classify units into port-hot-path, port-batch-ffi, keep-in-host, or blocked.","inputSchema":{"type":"object","properties":{"path":{"type":"string"}}}},
  {"name":"plan_rust_migration","description":"Generate a wave-ordered Rust migration plan and Keep-in-Host ledger.","inputSchema":{"type":"object","properties":{"path":{"type":"string"}}}},
  {"name":"verify_test_guard","description":"Verify test assertions were not weakened and golden fixtures match their locked SHA-256 baseline.","inputSchema":{"type":"object","properties":{"path":{"type":"string"},"stateless":{"type":"boolean"}}}},
  {"name":"run_diff_oracle","description":"Run CLI differential parity verification with exact JSON tokenization and redaction.","inputSchema":{"type":"object","required":["cases_path","baseline_cmd","candidate_cmd"],"properties":{"cases_path":{"type":"string"},"baseline_cmd":{"type":"string"},"candidate_cmd":{"type":"string"},"redact":{"type":"boolean"}}}},
  {"name":"manage_memory_rules","description":"List, add, or remove Loop-3 permanent migration invariants.","inputSchema":{"type":"object","properties":{"action":{"type":"string"},"path":{"type":"string"},"rule":{"type":"string"},"category":{"type":"string"},"id":{"type":"string"}}}}
]"#;

fn tool_envelope(text: &str, is_error: bool) -> String {
    format!(
        r#"{{"content":[{{"type":"text","text":{}}}],"isError":{}}}"#,
        json_escape(text),
        if is_error { "true" } else { "false" }
    )
}

pub fn handle_mcp_line(line: &str) -> Option<String> {
    let method = extract_json_string_field(line, "method")?;
    if method == "notifications/initialized" || method == "notifications/cancelled" {
        return None;
    }
    let id = extract_json_raw_field(line, "id").unwrap_or_else(|| "null".into());
    let params = extract_json_raw_field(line, "params").unwrap_or_else(|| "{}".into());

    if method == "initialize" {
        let req_v = extract_json_string_field(&params, "protocolVersion").unwrap_or_default();
        let ver = if SUPPORTED_VERSIONS.contains(&req_v.as_str()) {
            req_v
        } else {
            DEFAULT_VERSION.to_string()
        };
        return Some(format!(
            r#"{{"jsonrpc":"2.0","id":{id},"result":{{"protocolVersion":{},"capabilities":{{"tools":{{}}}},"serverInfo":{{"name":"rust-convert","version":{}}}}}}}"#,
            json_escape(&ver),
            json_escape(VERSION)
        ));
    }
    if method == "ping" {
        return Some(format!(r#"{{"jsonrpc":"2.0","id":{id},"result":{{}}}}"#));
    }
    if method == "tools/list" {
        return Some(format!(
            r#"{{"jsonrpc":"2.0","id":{id},"result":{{"tools":{TOOLS_JSON}}}}}"#
        ));
    }
    if method == "tools/call" {
        let name = extract_json_string_field(&params, "name").unwrap_or_default();
        let args = extract_json_raw_field(&params, "arguments").unwrap_or_else(|| "{}".into());
        let target = extract_json_string_field(&args, "path").unwrap_or_else(|| ".".into());

        let result_json = match name.as_str() {
            "assess_rust_portability" => {
                let rep = assess_repository(Path::new(&target));
                tool_envelope(&format_assess_terminal(&rep), false)
            }
            "plan_rust_migration" => {
                let rep = assess_repository(Path::new(&target));
                tool_envelope(&format_plan_markdown(&rep), false)
            }
            "verify_test_guard" => {
                let stateless = extract_json_raw_field(&args, "stateless").as_deref() == Some("true");
                let rep = verify_guard(Path::new(&target), stateless, false, false);
                tool_envelope(&format_guard_terminal(&rep), !rep.ok)
            }
            "run_diff_oracle" => {
                let cases = extract_json_string_field(&args, "cases_path").unwrap_or_default();
                let base = extract_json_string_field(&args, "baseline_cmd").unwrap_or_default();
                let cand = extract_json_string_field(&args, "candidate_cmd").unwrap_or_default();
                let redact = extract_json_raw_field(&args, "redact").as_deref() != Some("false");
                match run_cli_oracle(&base, &cand, Path::new(&cases), redact, false) {
                    Ok(rep) => tool_envelope(&format_oracle_terminal(&rep), !rep.ok),
                    Err(e) => tool_envelope(&format!("Error: {e}"), true),
                }
            }
            "manage_memory_rules" => {
                let action = extract_json_string_field(&args, "action").unwrap_or_else(|| "list".into());
                match action.as_str() {
                    "list" => {
                        let rules = list_memory_rules(Path::new(&target));
                        let txt = if rules.is_empty() {
                            "No memory rules recorded.".to_string()
                        } else {
                            rules
                                .iter()
                                .map(|r| format!("{} [{}]: {}", r.id, r.category, r.rule))
                                .collect::<Vec<_>>()
                                .join("\n")
                        };
                        tool_envelope(&txt, false)
                    }
                    "add" => {
                        let rule = extract_json_string_field(&args, "rule").unwrap_or_default();
                        let cat = extract_json_string_field(&args, "category");
                        match add_memory_rule(Path::new(&target), &rule, cat.as_deref()) {
                            Ok((_, entry, _)) => tool_envelope(&format!("{}: {}", entry.id, entry.rule), false),
                            Err(e) => tool_envelope(&format!("Error: {e}"), true),
                        }
                    }
                    "remove" => {
                        let rid = extract_json_string_field(&args, "id").unwrap_or_default();
                        match remove_memory_rule(Path::new(&target), &rid) {
                            Ok((rem, _)) => tool_envelope(&format!("Removed={rem}"), false),
                            Err(e) => tool_envelope(&format!("Error: {e}"), true),
                        }
                    }
                    _ => tool_envelope("Error: unknown action", true),
                }
            }
            _ => {
                return Some(format!(
                    r#"{{"jsonrpc":"2.0","id":{id},"error":{{"code":-32602,"message":{}}}}}"#,
                    json_escape(&format!("Unknown tool: {name}"))
                ));
            }
        };
        return Some(format!(r#"{{"jsonrpc":"2.0","id":{id},"result":{result_json}}}"#));
    }

    Some(format!(
        r#"{{"jsonrpc":"2.0","id":{id},"error":{{"code":-32601,"message":{}}}}}"#,
        json_escape(&format!("Method not found: {method}"))
    ))
}

pub fn serve_stdio() -> i32 {
    let stdin = io::stdin();
    let mut stdout = io::stdout();
    for line in stdin.lock().lines().map_while(Result::ok) {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Some(resp) = handle_mcp_line(trimmed) {
            let _ = writeln!(stdout, "{resp}");
            let _ = stdout.flush();
        }
    }
    0
}
