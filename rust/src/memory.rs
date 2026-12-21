use std::fs;
use std::path::Path;

use crate::json_tok::{extract_json_raw_field, extract_json_string_field, json_escape};

const STATE_DIR: &str = ".rust-convert";
const MEMORY_FILE: &str = "memory.json";
const RULES_MD: &str = "RULES.md";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MemoryRule {
    pub id: String,
    pub rule: String,
    pub category: String,
}

fn load_rules_and_next(root: &Path) -> (usize, Vec<MemoryRule>) {
    let p = root.join(STATE_DIR).join(MEMORY_FILE);
    let Ok(raw) = fs::read_to_string(p) else {
        return (1, Vec::new());
    };
    let next_id = extract_json_raw_field(&raw, "nextId")
        .and_then(|s| s.parse::<usize>().ok())
        .unwrap_or(1);
    let mut rules = Vec::new();
    if let Some(arr) = extract_json_raw_field(&raw, "rules") {
        let mut depth = 0i32;
        let mut start = None;
        for (i, ch) in arr.char_indices() {
            match ch {
                '{' => {
                    if depth == 0 {
                        start = Some(i);
                    }
                    depth += 1;
                }
                '}' => {
                    depth -= 1;
                    if depth == 0 {
                        if let Some(st) = start {
                            let obj = &arr[st..=i];
                            if let (Some(id), Some(rule)) = (
                                extract_json_string_field(obj, "id"),
                                extract_json_string_field(obj, "rule"),
                            ) {
                                let category = extract_json_string_field(obj, "category")
                                    .unwrap_or_else(|| "general".into());
                                rules.push(MemoryRule { id, rule, category });
                            }
                        }
                    }
                }
                _ => {}
            }
        }
    }
    (next_id.max(rules.len() + 1), rules)
}

fn save_rules(root: &Path, next_id: usize, rules: &[MemoryRule]) -> Result<(), String> {
    let dir = root.join(STATE_DIR);
    fs::create_dir_all(&dir).map_err(|e| format!("Failed creating .rust-convert: {e}"))?;
    let items = rules
        .iter()
        .map(|r| {
            format!(
                r#"{{"id":{},"rule":{},"category":{}}}"#,
                json_escape(&r.id),
                json_escape(&r.rule),
                json_escape(&r.category)
            )
        })
        .collect::<Vec<_>>()
        .join(",");
    let json = format!(r#"{{"nextId":{next_id},"rules":[{items}]}}"#);
    fs::write(dir.join(MEMORY_FILE), format!("{json}\n")).map_err(|e| format!("Failed writing memory.json: {e}"))?;
    let mut md = String::from("# Rust Convert Learned Invariants (Loop-3 Memory)\n\n");
    for r in rules {
        md.push_str(&format!("- **{}** `[{}]`: {}\n", r.id, r.category, r.rule));
    }
    fs::write(dir.join(RULES_MD), md).map_err(|e| format!("Failed writing RULES.md: {e}"))
}

pub fn add_memory_rule(root: &Path, rule: &str, category: Option<&str>) -> Result<(bool, MemoryRule, usize), String> {
    let clean: String = rule.split_whitespace().collect::<Vec<_>>().join(" ");
    if clean.is_empty() {
        return Err("Rule text must be non-empty.".into());
    }
    let clean: String = clean.chars().take(300).collect();
    let (next_id, mut rules) = load_rules_and_next(root);
    let low = clean.to_ascii_lowercase();
    if let Some(existing) = rules.iter().find(|r| r.rule.to_ascii_lowercase() == low) {
        return Ok((false, existing.clone(), rules.len()));
    }
    let entry = MemoryRule {
        id: format!("MEM-{next_id:03}"),
        rule: clean,
        category: category.unwrap_or("general").trim().to_string(),
    };
    rules.push(entry.clone());
    save_rules(root, next_id + 1, &rules)?;
    Ok((true, entry, rules.len()))
}

pub fn list_memory_rules(root: &Path) -> Vec<MemoryRule> {
    load_rules_and_next(root).1
}

pub fn remove_memory_rule(root: &Path, id: &str) -> Result<(bool, usize), String> {
    let (next_id, mut rules) = load_rules_and_next(root);
    let before = rules.len();
    rules.retain(|r| r.id != id);
    let removed = rules.len() < before;
    if removed {
        save_rules(root, next_id, &rules)?;
    }
    Ok((removed, rules.len()))
}
