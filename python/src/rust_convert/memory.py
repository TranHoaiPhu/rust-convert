from __future__ import annotations

import json
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

STATE_DIR = ".rust-convert"
MEMORY_FILE = "memory.json"
RULES_MD_FILE = "RULES.md"


def _load_ledger(root: Path) -> dict[str, Any]:
    mem_path = root / STATE_DIR / MEMORY_FILE
    if not mem_path.is_file():
        return {"nextId": 1, "rules": []}
    try:
        data = json.loads(mem_path.read_text("utf-8"))
        rules = data.get("rules", []) if isinstance(data, dict) else []
        next_id = int(data.get("nextId", len(rules) + 1)) if isinstance(data, dict) else len(rules) + 1
        return {"nextId": max(next_id, len(rules) + 1), "rules": rules if isinstance(rules, list) else []}
    except Exception:
        return {"nextId": 1, "rules": []}


def _save_ledger(root: Path, ledger: dict[str, Any]) -> None:
    state = root / STATE_DIR
    state.mkdir(parents=True, exist_ok=True)
    (state / MEMORY_FILE).write_text(json.dumps(ledger, indent=2) + "\n", encoding="utf-8")
    lines = ["# Rust Convert Learned Invariants (Loop-3 Memory)", ""]
    for r in ledger["rules"]:
        meta = r.get("category", "general")
        if r.get("trap"):
            meta = f"{meta}/{r['trap']}"
        lines.append(f"- **{r['id']}** `[{meta}]`: {r['rule']}")
    (state / RULES_MD_FILE).write_text("\n".join(lines) + "\n", encoding="utf-8")


def _norm_rule(text: str) -> str:
    return re.sub(r"\s+", " ", text.strip()).lower()


def add_memory_rule(
    root_dir: str | Path,
    *,
    rule: str,
    category: str | None = None,
    trap: str | None = None,
    evidence: str | None = None,
) -> dict[str, Any]:
    if not isinstance(rule, str) or not rule.strip():
        raise ValueError("Rule text must be a non-empty string.")
    clean = re.sub(r"[\r\n\t]+", " ", rule).strip()[:300]
    root = Path(root_dir).resolve()
    ledger = _load_ledger(root)
    norm = _norm_rule(clean)
    for existing in ledger["rules"]:
        if _norm_rule(str(existing.get("rule", ""))) == norm:
            return {"added": False, "entry": existing, "total": len(ledger["rules"])}
    next_num = int(ledger["nextId"])
    entry = {
        "id": f"MEM-{next_num:03d}",
        "rule": clean,
        "category": (category or "general").strip(),
        "trap": trap.strip() if isinstance(trap, str) and trap.strip() else None,
        "evidence": evidence.strip() if isinstance(evidence, str) and evidence.strip() else None,
        "createdAt": datetime.now(timezone.utc).isoformat(),
    }
    ledger["nextId"] = next_num + 1
    ledger["rules"].append(entry)
    _save_ledger(root, ledger)
    return {"added": True, "entry": entry, "total": len(ledger["rules"])}


def list_memory_rules(root_dir: str | Path) -> list[dict[str, Any]]:
    return list(_load_ledger(Path(root_dir).resolve())["rules"])


def remove_memory_rule(root_dir: str | Path, rule_id: str) -> dict[str, Any]:
    root = Path(root_dir).resolve()
    ledger = _load_ledger(root)
    before = len(ledger["rules"])
    ledger["rules"] = [r for r in ledger["rules"] if r.get("id") != rule_id]
    removed = len(ledger["rules"]) < before
    if removed:
        _save_ledger(root, ledger)
    return {"removed": removed, "id": rule_id, "total": len(ledger["rules"])}
