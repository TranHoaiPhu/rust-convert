use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Instant;

use crate::json_tok::json_escape;
use crate::VERSION;

const MAX_SCAN_FILE_BYTES: u64 = 1024 * 1024;

const ALWAYS_IGNORE_DIRS: &[&str] = &[
    ".git", ".hg", ".svn", ".rust-convert", "node_modules", ".next", ".nuxt", ".svelte-kit",
    ".venv", "venv", "__pycache__", ".mypy_cache", ".pytest_cache", ".ruff_cache", ".tox",
    "vendor", "Pods", ".gradle", ".idea", ".vscode", "coverage", ".turbo", ".cache", "third_party",
];

const BUILD_OUTPUT_DIRS: &[&str] = &["dist", "build", "target", "out", ".output", "storybook-static"];

#[derive(Debug, Clone)]
pub struct TrapHit {
    pub id: String,
    pub severity: &'static str,
    pub count: usize,
}

#[derive(Debug, Clone)]
pub struct UnitReport {
    pub id: String,
    pub language: String,
    pub files: Vec<String>,
    pub loc: usize,
    pub loops: usize,
    pub compute_primitives: usize,
    pub compute_density: f64,
    pub direct_tests: usize,
    pub verdict: String,
    pub portability_score: u32,
    pub priority: u32,
    pub boundary_strategy: String,
    pub reasons: Vec<String>,
    pub traps: Vec<TrapHit>,
}

#[derive(Debug, Clone)]
pub struct AssessReport {
    pub version: String,
    pub target: String,
    pub elapsed_ms: f64,
    pub recommendation: String,
    pub languages: BTreeMap<String, usize>,
    pub source_files: usize,
    pub test_files: usize,
    pub ui_files: usize,
    pub total_loc: usize,
    pub port_hot_path: usize,
    pub port_batch_ffi: usize,
    pub keep_in_host: usize,
    pub blocked: usize,
    pub start_here: Vec<String>,
    pub units: Vec<UnitReport>,
}

pub fn detect_language(path: &Path) -> Option<&'static str> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    match ext.as_str() {
        "py" | "pyi" => Some("python"),
        "ts" | "js" | "mjs" | "cjs" => Some("typescript"),
        "tsx" | "jsx" | "vue" | "svelte" | "astro" | "css" | "scss" | "less" | "html" => Some("ui"),
        "go" => Some("go"),
        "java" => Some("java"),
        "kt" | "kts" => Some("kotlin"),
        "c" | "h" | "cc" | "cpp" | "cxx" | "hpp" => Some("c_cpp"),
        "cs" => Some("csharp"),
        "rb" => Some("ruby"),
        "php" => Some("php"),
        "swift" => Some("swift"),
        "ps1" | "psm1" => Some("powershell"),
        "rs" => Some("rust"),
        _ => None,
    }
}

pub fn is_test_path(rel: &str) -> bool {
    let low = rel.to_ascii_lowercase();
    let parts: Vec<&str> = low.split('/').collect();
    if parts.len() > 1
        && parts[..parts.len() - 1]
            .iter()
            .any(|p| matches!(*p, "test" | "tests" | "__tests__" | "spec" | "specs"))
    {
        return true;
    }
    let base = parts.last().copied().unwrap_or("");
    base.starts_with("test_")
        || base.contains("_test.")
        || base.contains(".test.")
        || base.contains(".spec.")
        || base.ends_with("tests.py")
        || base.ends_with("_tests.rs")
}

pub fn strip_code_noise(content: &str, lang: &str, strip_strings: bool) -> String {
    let bytes = content.as_bytes();
    let n = bytes.len();
    let mut out = String::with_capacity(n);
    let mut i = 0;
    let is_hash = matches!(lang, "python" | "ruby" | "powershell");
    while i < n {
        let ch = bytes[i];
        let nxt = if i + 1 < n { bytes[i + 1] } else { 0 };
        if is_hash && ch == b'#' {
            while i < n && bytes[i] != b'\n' {
                i += 1;
            }
            continue;
        }
        if !is_hash && ch == b'/' && nxt == b'/' {
            while i < n && bytes[i] != b'\n' {
                i += 1;
            }
            continue;
        }
        if !is_hash && ch == b'/' && nxt == b'*' {
            i += 2;
            while i + 1 < n && !(bytes[i] == b'*' && bytes[i + 1] == b'/') {
                if bytes[i] == b'\n' {
                    out.push('\n');
                }
                i += 1;
            }
            i = (i + 2).min(n);
            continue;
        }
        if matches!(ch, b'"' | b'\'' | b'`') {
            let quote = ch;
            i += 1;
            out.push(if strip_strings { ' ' } else { quote as char });
            while i < n && bytes[i] != quote {
                if bytes[i] == b'\\' {
                    if !strip_strings && i + 1 < n {
                        out.push('\\');
                        out.push(bytes[i + 1] as char);
                    }
                    i = (i + 2).min(n);
                    continue;
                }
                if bytes[i] == b'\n' {
                    out.push('\n');
                    if quote != b'`' {
                        break;
                    }
                } else if !strip_strings {
                    out.push(bytes[i] as char);
                }
                i += 1;
            }
            if i < n && bytes[i] == quote {
                out.push(if strip_strings { ' ' } else { quote as char });
                i += 1;
            }
            continue;
        }
        // Copy UTF-8 character safely
        if let Some(c) = content[i..].chars().next() {
            out.push(c);
            i += c.len_utf8();
        } else {
            i += 1;
        }
    }
    out
}

fn load_ignore_prefixes(root: &Path) -> Vec<String> {
    let p = root.join(".rustconvertignore");
    let Ok(text) = fs::read_to_string(p) else {
        return Vec::new();
    };
    text.lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with('#'))
        .map(|l| l.trim_end_matches('/').replace('\\', "/"))
        .collect()
}

fn walk_files(root: &Path, ignores: &[String], out: &mut Vec<(String, PathBuf)>, cur: &Path, rel_dir: &str) {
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
        if ignores.iter().any(|p| rel == *p || rel.starts_with(&format!("{p}/"))) {
            continue;
        }
        if path.is_dir() {
            if ALWAYS_IGNORE_DIRS.contains(&name) || BUILD_OUTPUT_DIRS.contains(&name) {
                continue;
            }
            walk_files(root, ignores, out, &path, &rel);
        } else if path.is_file() {
            out.push((rel, path));
        }
    }
}

fn derive_unit_id(rel: &str) -> String {
    let parts: Vec<&str> = rel.split('/').collect();
    let stem = Path::new(parts.last().copied().unwrap_or(rel))
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(rel);
    if parts.len() == 1 {
        return stem.to_string();
    }
    if parts.len() == 2 && matches!(parts[0], "src" | "lib" | "pkg" | "app" | "core") {
        return format!("{}/{stem}", parts[0]);
    }
    format!("{}/{}", parts[0], parts[1])
}

fn count_word(text: &str, word: &str) -> usize {
    let bytes = text.as_bytes();
    let w = word.as_bytes();
    let mut count = 0;
    let mut i = 0;
    while i + w.len() <= bytes.len() {
        if &bytes[i..i + w.len()] == w {
            let left_ok = i == 0 || !(bytes[i - 1].is_ascii_alphanumeric() || bytes[i - 1] == b'_');
            let right_ok = i + w.len() == bytes.len()
                || !(bytes[i + w.len()].is_ascii_alphanumeric() || bytes[i + w.len()] == b'_');
            if left_ok && right_ok {
                count += 1;
                i += w.len();
                continue;
            }
        }
        i += 1;
    }
    count
}

fn scan_traps(content: &str, lang: &str) -> Vec<TrapHit> {
    let code_all = strip_code_noise(content, lang, true);
    let code_cmt = strip_code_noise(content, lang, false);
    let mut hits = Vec::new();

    if lang == "python" {
        let ascii_n = code_cmt
            .lines()
            .filter(|l| (l.contains("json.dumps(") || l.contains("json.dump(")) && !l.contains("ensure_ascii=False") && !l.contains("ensure_ascii = False"))
            .count();
        if ascii_n > 0 {
            hits.push(TrapHit { id: "PY-JSON-ASCII".into(), severity: "high", count: ascii_n });
        }
        let floor_n = code_all.lines().filter(|l| l.contains("//") && !l.contains("://") && !l.contains("//=")).count();
        if floor_n > 0 {
            hits.push(TrapHit { id: "PY-FLOOR-DIV".into(), severity: "high", count: floor_n });
        }
        let round_n = code_all.lines().filter(|l| l.contains("round(")).count();
        if round_n > 0 {
            hits.push(TrapHit { id: "PY-BANKER-ROUND".into(), severity: "medium", count: round_n });
        }
        let compiled_n = code_all
            .lines()
            .filter(|l| {
                l.contains("@njit") || l.contains("@jit") || count_word(l, "numba") > 0
                    || count_word(l, "torch") > 0 || count_word(l, "tensorflow") > 0
                    || count_word(l, "jax") > 0 || l.contains("np.dot") || l.contains("np.matmul")
            })
            .count();
        if compiled_n > 0 {
            hits.push(TrapHit { id: "ALREADY-COMPILED".into(), severity: "high", count: compiled_n });
        }
    }

    if lang == "typescript" {
        let utf16_n = code_all
            .lines()
            .filter(|l| {
                l.contains(".charCodeAt(") || l.contains(".codePointAt(") || l.contains(".substring(")
                    || l.contains(".slice(") || l.contains(".indexOf(")
            })
            .count();
        if utf16_n > 0 {
            hits.push(TrapHit { id: "JS-UTF16-INDEX".into(), severity: "high", count: utf16_n });
        }
    }

    let dyn_n = code_all
        .lines()
        .filter(|l| {
            l.contains("eval(")
                || l.contains("exec(")
                || l.contains("importlib.import_module(")
                || l.contains("__import__(")
                || l.contains("new Function(")
                || l.contains("Invoke-Expression")
        })
        .count();
    if dyn_n > 0 {
        hits.push(TrapHit { id: "DYNAMIC-CODE".into(), severity: "critical", count: dyn_n });
    }

    let stream_n = code_cmt
        .lines()
        .filter(|l| {
            let low = l.to_ascii_lowercase();
            (low.contains("for ")
                && (low.contains("chunk ") || low.contains("token ") || low.contains("delta ") || low.contains("event ") || low.contains("frame "))
                && (low.contains(" in ") || low.contains(" of ")))
                || low.contains("async for ")
                || low.contains("readablestream")
                || low.contains("text/event-stream")
                || low.contains("sse_stream")
        })
        .count();
    if stream_n > 0 {
        hits.push(TrapHit { id: "FFI-CHATTER-STREAM".into(), severity: "high", count: stream_n });
    }

    let orm_n = code_all
        .lines()
        .filter(|l| {
            l.contains("models.Model")
                || l.contains("django.db")
                || l.contains(".objects.filter(")
                || l.contains(".objects.get(")
                || l.contains("prisma.")
                || l.contains("@Entity")
        })
        .count();
    if orm_n > 0 {
        hits.push(TrapHit { id: "ORM-CRUD-GLUE".into(), severity: "medium", count: orm_n });
    }

    hits
}

pub fn assess_repository(root_dir: &Path) -> AssessReport {
    let started = Instant::now();
    let root = fs::canonicalize(root_dir).unwrap_or_else(|_| root_dir.to_path_buf());
    let ignores = load_ignore_prefixes(&root);
    let mut files = Vec::new();
    walk_files(&root, &ignores, &mut files, &root, "");

    struct Bucket {
        lang_votes: BTreeMap<String, usize>,
        files: Vec<String>,
        loc: usize,
        loops: usize,
        compute_primitives: usize,
        io_hits: usize,
        ui_files: usize,
        traps: BTreeMap<String, TrapHit>,
        has_host_framework: Vec<String>,
    }

    let mut buckets: BTreeMap<String, Bucket> = BTreeMap::new();
    let mut languages: BTreeMap<String, usize> = BTreeMap::new();
    let mut test_contents: Vec<String> = Vec::new();
    let mut source_files = 0usize;
    let mut test_files = 0usize;
    let mut ui_files = 0usize;
    let mut total_loc = 0usize;

    for (rel, abs) in files {
        let Some(lang) = detect_language(&abs) else {
            continue;
        };
        let Ok(meta) = fs::metadata(&abs) else {
            continue;
        };
        if meta.len() > MAX_SCAN_FILE_BYTES {
            continue;
        }
        let Ok(content) = fs::read_to_string(&abs) else {
            continue;
        };

        if lang != "ui" && is_test_path(&rel) {
            test_files += 1;
            test_contents.push(content);
            continue;
        }

        source_files += 1;
        let loc = content.lines().filter(|l| !l.trim().is_empty()).count();
        total_loc += loc;
        if lang == "ui" {
            ui_files += 1;
        } else {
            *languages.entry(lang.to_string()).or_insert(0) += 1;
        }

        let uid = derive_unit_id(&rel);
        let b = buckets.entry(uid).or_insert_with(|| Bucket {
            lang_votes: BTreeMap::new(),
            files: Vec::new(),
            loc: 0,
            loops: 0,
            compute_primitives: 0,
            io_hits: 0,
            ui_files: 0,
            traps: BTreeMap::new(),
            has_host_framework: Vec::new(),
        });
        b.files.push(rel);
        *b.lang_votes.entry(lang.to_string()).or_insert(0) += loc;
        b.loc += loc;
        if lang == "ui" {
            b.ui_files += 1;
        } else if lang != "rust" {
            let code_only = strip_code_noise(&content, lang, true);
            b.loops += count_word(&code_only, "for") + count_word(&code_only, "while") + count_word(&code_only, "loop");
            for kw in &[
                "bytearray", "memoryview", "zlib", "gzip", "hashlib", "hmac", "sha256", "blake2", "crc32",
                "TextEncoder", "TextDecoder", "Uint8Array", "DataView", "ArrayBuffer", "charCodeAt",
                "codePointAt", "encode", "decode", "tokenize", "lexer", "parser", "compress", "decompress",
            ] {
                b.compute_primitives += count_word(&code_only, kw);
            }
            for pat in &["struct.pack", "struct.unpack", "Buffer.from", "crypto.createHash", "<<", ">>", "^=", "|=", "&=", "+=", "*="] {
                b.compute_primitives += code_only.matches(pat).count();
            }
            if lang == "python" {
                b.compute_primitives += code_only.lines().filter(|l| l.contains("//") && !l.contains("://")).count();
                if code_only.contains("django") {
                    b.has_host_framework.push("django".into());
                }
                if code_only.contains("sqlalchemy") {
                    b.has_host_framework.push("sqlalchemy".into());
                }
            }
            for io_kw in &["subprocess", "spawnSync", "execFile", "child_process", "readFileSync", "writeFileSync"] {
                b.io_hits += count_word(&code_only, io_kw);
            }
            for th in scan_traps(&content, lang) {
                b.traps
                    .entry(th.id.clone())
                    .and_modify(|e| e.count += th.count)
                    .or_insert(th);
            }
        }
    }

    let mut units = Vec::new();
    for (uid, mut b) in buckets {
        b.has_host_framework.sort();
        b.has_host_framework.dedup();
        let primary_lang = b
            .lang_votes
            .iter()
            .max_by_key(|(_, v)| *v)
            .map(|(k, _)| k.clone())
            .unwrap_or_else(|| "unknown".into());
        let loc_f = b.loc.max(1) as f64;
        let density = ((((b.loops * 3 + b.compute_primitives * 2) as f64) / loc_f) * 100.0 * 100.0).round() / 100.0;
        let traps: Vec<TrapHit> = b.traps.into_values().collect();
        let trap_ids: BTreeSet<&str> = traps.iter().map(|t| t.id.as_str()).collect();
        let stem = Path::new(&uid).file_name().and_then(|s| s.to_str()).unwrap_or(&uid);
        let direct_tests = test_contents.iter().filter(|tc| tc.contains(stem)).count();

        let (verdict, score, priority, strat, reasons) = if primary_lang == "rust" {
            ("keep-in-host".into(), 100, 0, "already-rust".into(), vec!["Already implemented in Rust.".into()])
        } else if primary_lang == "ui" || b.ui_files == b.files.len() {
            ("keep-in-host".into(), 10, 0, "keep-in-host".into(), vec!["UI/presentation layer belongs in the host framework.".into()])
        } else if trap_ids.contains("DYNAMIC-CODE") {
            ("blocked".into(), 15, 0, "refactor-before-port".into(), vec!["Uses dynamic code execution or runtime evaluation.".into()])
        } else if trap_ids.contains("ALREADY-COMPILED") && density < 5.0 {
            ("keep-in-host".into(), 25, 10, "keep-in-host".into(), vec!["Already executes compiled native kernels (Numba/PyTorch/NumPy).".into()])
        } else if !b.has_host_framework.is_empty() && density < 4.0 {
            ("keep-in-host".into(), 20, 5, "keep-in-host".into(), vec![format!("Tightly coupled to host-only framework ({}).", b.has_host_framework.join(", "))])
        } else if trap_ids.contains("ORM-CRUD-GLUE") && density < 3.5 {
            ("keep-in-host".into(), 30, 10, "keep-in-host".into(), vec!["I/O-bound ORM/CRUD glue waits on the database rather than host CPU.".into()])
        } else if b.io_hits >= 3 && b.io_hits >= b.compute_primitives * 2 {
            ("keep-in-host".into(), 35, 10, "keep-in-host".into(), vec!["I/O and orchestration glue dominated by syscalls.".into()])
        } else {
            let has_stream = trap_ids.contains("FFI-CHATTER-STREAM") && b.loc >= 25 && b.loops >= 2;
            let has_compute = b.loc >= 25 && b.loops >= 2 && b.compute_primitives >= 2 && density >= 3.0;
            let has_batch = b.loc >= 30 && b.loops >= 1 && b.compute_primitives >= 2 && density >= 2.0;
            if !(has_stream || has_compute || has_batch) {
                ("keep-in-host".into(), 40, 10, "keep-in-host".into(), vec![format!("No measurable CPU-bound compute ({} LOC, density {}).", b.loc, density)])
            } else {
                let mut sc: i32 = 90;
                for t in &traps {
                    sc -= match t.severity {
                        "critical" => 30,
                        "high" => 10,
                        "medium" => 5,
                        _ => 2,
                    };
                }
                if direct_tests > 0 {
                    sc += 6;
                }
                let sc_u = sc.clamp(15, 98) as u32;
                let prio = ((sc_u as f64) * 0.45 + (density * 7.0).min(35.0) + if direct_tests > 0 { 12.0 } else { 0.0 } + if has_stream { 10.0 } else { 0.0 })
                    .round()
                    .clamp(1.0, 100.0) as u32;
                if has_stream || (b.loc >= 120 && density >= 10.0) {
                    (
                        "port-hot-path".into(),
                        sc_u,
                        prio,
                        "full-hot-path".into(),
                        vec!["Per-token/streaming hot path; migrate behind coarse boundary rather than per-item FFI.".into()],
                    )
                } else {
                    let bridge = if primary_lang == "python" {
                        "coarse-batch-ffi (PyO3)"
                    } else if primary_lang == "typescript" {
                        "coarse-batch-ffi (napi-rs / wasm-bindgen)"
                    } else {
                        "coarse-batch-ffi"
                    };
                    (
                        "port-batch-ffi".into(),
                        sc_u,
                        prio,
                        bridge.into(),
                        vec![format!("Bounded compute module ({} LOC, density {}) suitable for batched FFI.", b.loc, density)],
                    )
                }
            }
        };

        units.push(UnitReport {
            id: uid,
            language: primary_lang,
            files: b.files,
            loc: b.loc,
            loops: b.loops,
            compute_primitives: b.compute_primitives,
            compute_density: density,
            direct_tests,
            verdict,
            portability_score: score,
            priority,
            boundary_strategy: strat,
            reasons,
            traps,
        });
    }

    units.sort_by(|a, b| {
        let rank = |v: &str| match v {
            "port-hot-path" => 0,
            "port-batch-ffi" => 1,
            "keep-in-host" => 2,
            _ => 3,
        };
        rank(&a.verdict)
            .cmp(&rank(&b.verdict))
            .then_with(|| b.priority.cmp(&a.priority))
            .then_with(|| a.id.cmp(&b.id))
    });

    let port_hot_path = units.iter().filter(|u| u.verdict == "port-hot-path").count();
    let port_batch_ffi = units.iter().filter(|u| u.verdict == "port-batch-ffi").count();
    let keep_in_host = units.iter().filter(|u| u.verdict == "keep-in-host").count();
    let blocked = units.iter().filter(|u| u.verdict == "blocked").count();
    let portable = port_hot_path + port_batch_ffi;

    let recommendation = if source_files == 0 {
        "do-not-convert"
    } else if languages.len() == 1 && languages.contains_key("rust") {
        "already-rust"
    } else if portable == 0 {
        "do-not-convert"
    } else if keep_in_host > 0 || blocked > 0 {
        "selective-migration"
    } else {
        "full-migration-candidate"
    }
    .to_string();

    let start_here: Vec<String> = units
        .iter()
        .filter(|u| u.verdict == "port-hot-path" || u.verdict == "port-batch-ffi")
        .take(3)
        .map(|u| u.id.clone())
        .collect();

    AssessReport {
        version: VERSION.to_string(),
        target: root.display().to_string(),
        elapsed_ms: (started.elapsed().as_secs_f64() * 10000.0).round() / 10.0,
        recommendation,
        languages,
        source_files,
        test_files,
        ui_files,
        total_loc,
        port_hot_path,
        port_batch_ffi,
        keep_in_host,
        blocked,
        start_here,
        units,
    }
}

pub fn format_assess_terminal(r: &AssessReport) -> String {
    let langs = if r.languages.is_empty() {
        "none".to_string()
    } else {
        r.languages
            .iter()
            .map(|(k, v)| format!("{k}({v})"))
            .collect::<Vec<_>>()
            .join(", ")
    };
    let mut out = format!(
        "rust-convert assess v{}\nRecommendation: {}\nLanguages: {}\nUnits: {} total | port-hot-path: {} | port-batch-ffi: {} | keep-in-host: {} | blocked: {}\nFiles: {} source, {} test, {} UI | {} LOC\n",
        r.version, r.recommendation, langs, r.units.len(), r.port_hot_path, r.port_batch_ffi, r.keep_in_host, r.blocked, r.source_files, r.test_files, r.ui_files, r.total_loc
    );
    if !r.start_here.is_empty() {
        out.push_str(&format!("Start here: {}\n", r.start_here.join(", ")));
    }
    out.push_str("\nUnit Verdicts:\n");
    for u in &r.units {
        out.push_str(&format!(
            "  [{}] {} ({}, {} LOC, density={}, score={}/100, tests={})\n",
            u.verdict.to_ascii_uppercase(),
            u.id,
            u.language,
            u.loc,
            u.compute_density,
            u.portability_score,
            u.direct_tests
        ));
        if u.verdict == "port-hot-path" || u.verdict == "port-batch-ffi" {
            out.push_str(&format!("    Strategy: {}\n", u.boundary_strategy));
            if !u.traps.is_empty() {
                let ts = u
                    .traps
                    .iter()
                    .map(|t| format!("{}({})", t.id, t.count))
                    .collect::<Vec<_>>()
                    .join(", ");
                out.push_str(&format!("    Traps:    {ts}\n"));
            }
        } else if let Some(why) = u.reasons.first() {
            out.push_str(&format!("    Why:      {why}\n"));
        }
    }
    out
}

pub fn format_assess_json(r: &AssessReport) -> String {
    let units_json = r
        .units
        .iter()
        .map(|u| {
            let traps = u
                .traps
                .iter()
                .map(|t| format!(r#"{{"id":{},"severity":{},"count":{}}}"#, json_escape(&t.id), json_escape(t.severity), t.count))
                .collect::<Vec<_>>()
                .join(",");
            format!(
                r#"{{"id":{},"language":{},"loc":{},"computeDensity":{},"verdict":{},"portabilityScore":{},"priority":{},"boundaryStrategy":{},"traps":[{}]}}"#,
                json_escape(&u.id),
                json_escape(&u.language),
                u.loc,
                u.compute_density,
                json_escape(&u.verdict),
                u.portability_score,
                u.priority,
                json_escape(&u.boundary_strategy),
                traps
            )
        })
        .collect::<Vec<_>>()
        .join(",");
    format!(
        r#"{{"tool":"rust-convert","version":{},"target":{},"recommendation":{},"summary":{{"sourceFiles":{},"testFiles":{},"uiFiles":{},"totalLoc":{},"units":{},"portHotPath":{},"portBatchFfi":{},"keepInHost":{},"blocked":{}}},"units":[{}]}}"#,
        json_escape(&r.version),
        json_escape(&r.target),
        json_escape(&r.recommendation),
        r.source_files,
        r.test_files,
        r.ui_files,
        r.total_loc,
        r.units.len(),
        r.port_hot_path,
        r.port_batch_ffi,
        r.keep_in_host,
        r.blocked,
        units_json
    )
}

pub fn format_plan_markdown(r: &AssessReport) -> String {
    let strat = if r.port_hot_path > 0 {
        "strangler-hot-path"
    } else if r.port_batch_ffi > 0 {
        "coarse-batch-ffi"
    } else {
        "keep-in-host"
    };
    let mut out = format!(
        "# Rust Migration Plan\n\n- **Target:** `{}`\n- **Overall Verdict:** `{}`\n- **Strategy:** `{}`\n- **Units:** {} total (`{}` port-hot-path, `{}` port-batch-ffi, `{}` keep-in-host, `{}` blocked)\n\n## Pre-Migration Gates\n\n- [ ] Approve Keep-vs-Port scope before writing Rust.\n- [ ] Run `rust-convert guard lock .` before modifying tests or code.\n- [ ] Verify parity with `rust-convert oracle --redact` before cutover.\n",
        r.target, r.recommendation, strat, r.units.len(), r.port_hot_path, r.port_batch_ffi, r.keep_in_host, r.blocked
    );
    let portable: Vec<&UnitReport> = r
        .units
        .iter()
        .filter(|u| u.verdict == "port-hot-path" || u.verdict == "port-batch-ffi")
        .collect();
    if !portable.is_empty() {
        out.push_str("\n## Wave 1 Candidates\n\n");
        for u in portable {
            out.push_str(&format!("- `{}` (`{}`, `{}`, score {}/100)\n", u.id, u.verdict, u.boundary_strategy, u.portability_score));
        }
    }
    let keep: Vec<&UnitReport> = r.units.iter().filter(|u| u.verdict == "keep-in-host").collect();
    if !keep.is_empty() {
        out.push_str("\n## Keep-in-Host Ledger\n\n");
        for u in keep {
            out.push_str(&format!("- `{}`: {}\n", u.id, u.reasons.first().map(String::as_str).unwrap_or("Keep in host.")));
        }
    }
    out
}
