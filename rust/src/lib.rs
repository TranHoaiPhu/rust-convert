pub mod assess;
pub mod guard;
pub mod json_tok;
pub mod mcp;
pub mod memory;
pub mod oracle;
pub mod sha256;

pub const VERSION: &str = env!("CARGO_PKG_VERSION");

use std::fs;
use std::path::Path;

pub fn run_cli<I: IntoIterator<Item = String>>(args_iter: I) -> i32 {
    let args: Vec<String> = args_iter.into_iter().collect();
    if args.is_empty() || args.iter().any(|a| a == "--help" || a == "-h") {
        println!(
            "rust-convert v{VERSION} - Polyglot Rust migration triage, guard, differential oracle, and MCP server.\n\n\
Usage:\n  rust-convert assess [dir] [--json] [-o <file>]\n  rust-convert plan [dir] [-o <file>]\n  rust-convert guard lock [dir] [--json]\n  rust-convert guard verify [dir] [--against <git-ref>] [--stateless] [--allow-test-edits] [--allow-fixture-update] [--json]\n  rust-convert oracle --baseline <cmd> --candidate <cmd> --cases <jsonl> [--redact] [--stderr exact|ignore|normalized] [--repeat <n>] [--ignore-json-whitespace] [--json]\n  rust-convert memory <add|list|remove> [dir] [--rule <text>] [--category <cat>] [--id <MEM-XXX>]\n  rust-convert --mcp"
        );
        return 0;
    }
    if args.iter().any(|a| a == "--version" || a == "-v") {
        println!("{VERSION}");
        return 0;
    }
    if args.iter().any(|a| a == "--mcp") || args[0] == "mcp" {
        return mcp::serve_stdio();
    }

    let write_out = |text: &str, out_path: Option<&str>| -> i32 {
        if let Some(p) = out_path {
            if let Err(e) = fs::write(p, text) {
                eprintln!("Error writing {p}: {e}");
                return 1;
            }
            println!("Wrote {p}");
        } else {
            print!("{text}");
        }
        0
    };

    let flag_val = |flag: &str| -> Option<String> {
        args.windows(2).find(|w| w[0] == flag).map(|w| w[1].clone())
    };
    let out_opt = flag_val("-o").or_else(|| flag_val("--output"));

    match args[0].as_str() {
        "assess" => {
            let target = args.get(1).filter(|s| !s.starts_with('-')).map(String::as_str).unwrap_or(".");
            let rep = assess::assess_repository(Path::new(target));
            let text = if args.iter().any(|a| a == "--json") {
                format!("{}\n", assess::format_assess_json(&rep))
            } else {
                assess::format_assess_terminal(&rep)
            };
            write_out(&text, out_opt.as_deref())
        }
        "plan" => {
            let target = args.get(1).filter(|s| !s.starts_with('-')).map(String::as_str).unwrap_or(".");
            let rep = assess::assess_repository(Path::new(target));
            let text = assess::format_plan_markdown(&rep);
            write_out(&text, out_opt.as_deref())
        }
        "guard" => {
            let sub = args.get(1).map(String::as_str).unwrap_or("");
            let target = args.get(2).filter(|s| !s.starts_with('-')).map(String::as_str).unwrap_or(".");
            match sub {
                "lock" => match guard::lock_guard(Path::new(target)) {
                    Ok(s) => {
                        let text = if args.iter().any(|a| a == "--json") {
                            format!("{}\n", guard::format_lock_json(&s))
                        } else {
                            format!(
                                "Locked guard baseline: {}\nTest files: {} | Strict assertions: {} | Weak assertions: {} | Golden fixtures: {}\n",
                                s.lock_path, s.test_files, s.strict_assertions, s.weak_assertions, s.fixture_count
                            )
                        };
                        write_out(&text, out_opt.as_deref())
                    }
                    Err(e) => {
                        eprintln!("Error: {e}");
                        1
                    }
                },
                "verify" => {
                    let stateless = args.iter().any(|a| a == "--stateless");
                    let allow_te = args.iter().any(|a| a == "--allow-test-edits");
                    let allow_fx = args.iter().any(|a| a == "--allow-fixture-update");
                    let against = flag_val("--against");
                    let rep = guard::verify_guard_with_options(
                        Path::new(target),
                        guard::GuardVerifyOptions {
                            stateless,
                            allow_test_edits: allow_te,
                            allow_fixture_update: allow_fx,
                            against_ref: against.as_deref(),
                        },
                    );
                    let text = if args.iter().any(|a| a == "--json") {
                        format!("{}\n", guard::format_guard_json(&rep))
                    } else {
                        guard::format_guard_terminal(&rep)
                    };
                    let _ = write_out(&text, out_opt.as_deref());
                    if rep.ok { 0 } else { 1 }
                }
                _ => {
                    eprintln!("Error: unknown guard subcommand. Use `guard lock` or `guard verify`.");
                    1
                }
            }
        }
        "oracle" => {
            let base = flag_val("--baseline").unwrap_or_default();
            let cand = flag_val("--candidate").unwrap_or_default();
            let cases = flag_val("--cases").unwrap_or_default();
            if base.is_empty() || cand.is_empty() || cases.is_empty() {
                eprintln!("Error: --baseline, --candidate, and --cases are required.");
                return 1;
            }
            let redact = args.iter().any(|a| a == "--redact");
            let ignore_ws = args.iter().any(|a| a == "--ignore-json-whitespace");
            let stderr_mode = match flag_val("--stderr") {
                Some(raw) => match oracle::StderrMode::parse(&raw) {
                    Ok(m) => m,
                    Err(e) => {
                        eprintln!("Error: {e}");
                        return 1;
                    }
                },
                None => oracle::StderrMode::Exact,
            };
            let repeat = match flag_val("--repeat") {
                Some(raw) => match raw.parse::<usize>() {
                    Ok(n) if n >= 1 => n,
                    _ => {
                        eprintln!("Error: invalid --repeat value \"{raw}\" (must be >= 1).");
                        return 1;
                    }
                },
                None => 1,
            };
            match oracle::run_cli_oracle_with_options(
                &base,
                &cand,
                Path::new(&cases),
                oracle::CliOracleOptions {
                    redact,
                    ignore_json_whitespace: ignore_ws,
                    stderr_mode,
                    repeat,
                },
            ) {
                Ok(rep) => {
                    let text = if args.iter().any(|a| a == "--json") {
                        format!("{}\n", oracle::format_oracle_json(&rep))
                    } else {
                        oracle::format_oracle_terminal(&rep)
                    };
                    let _ = write_out(&text, out_opt.as_deref());
                    if rep.ok { 0 } else { 1 }
                }
                Err(e) => {
                    eprintln!("Error: {e}");
                    1
                }
            }
        }
        "memory" => {
            let sub = args.get(1).map(String::as_str).unwrap_or("list");
            let target = args.get(2).filter(|s| !s.starts_with('-')).map(String::as_str).unwrap_or(".");
            match sub {
                "add" => {
                    let rule = flag_val("--rule").unwrap_or_default();
                    let cat = flag_val("--category");
                    match memory::add_memory_rule(Path::new(target), &rule, cat.as_deref()) {
                        Ok((added, e, tot)) => {
                            println!("{} {}: {} (total: {tot})", if added { "Recorded" } else { "Already exists" }, e.id, e.rule);
                            0
                        }
                        Err(e) => {
                            eprintln!("Error: {e}");
                            1
                        }
                    }
                }
                "list" => {
                    let rules = memory::list_memory_rules(Path::new(target));
                    if rules.is_empty() {
                        println!("No memory rules recorded in .rust-convert/memory.json");
                    } else {
                        for r in rules {
                            println!("{} [{}]: {}", r.id, r.category, r.rule);
                        }
                    }
                    0
                }
                "remove" => {
                    let id = flag_val("--id").unwrap_or_default();
                    match memory::remove_memory_rule(Path::new(target), &id) {
                        Ok((rem, tot)) => {
                            println!("Removed {id}: {rem} (remaining: {tot})");
                            0
                        }
                        Err(e) => {
                            eprintln!("Error: {e}");
                            1
                        }
                    }
                }
                _ => {
                    eprintln!("Error: unknown memory subcommand.");
                    1
                }
            }
        }
        other => {
            eprintln!("Error: unknown command \"{other}\". Run `rust-convert --help`.");
            1
        }
    }
}
