from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from .assess import VERSION, assess_repository, build_migration_plan, format_assess_terminal, format_plan_markdown
from .guard import format_guard_terminal, lock_guard, verify_guard
from .mcp_server import serve_stdio
from .memory import add_memory_rule, list_memory_rules, remove_memory_rule
from .oracle import format_oracle_terminal, load_cases_jsonl, run_cli_oracle, run_http_oracle


def _write_out(text: str, output_path: str | None) -> None:
    if output_path:
        p = Path(output_path).resolve()
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(text, encoding="utf-8")
        sys.stdout.write(f"Wrote {p}\n")
    else:
        sys.stdout.write(text)


def main(argv: list[str] | None = None) -> int:
    args_list = list(sys.argv[1:] if argv is None else argv)
    if "--version" in args_list or "-v" in args_list:
        sys.stdout.write(f"{VERSION}\n")
        return 0
    if "--mcp" in args_list or (args_list and args_list[0] == "mcp"):
        return serve_stdio()

    parser = argparse.ArgumentParser(prog="rust-convert", description="Polyglot Rust migration triage, guard, oracle, and MCP server.")
    sub = parser.add_subparsers(dest="command")

    p_assess = sub.add_parser("assess")
    p_assess.add_argument("target", nargs="?", default=".")
    p_assess.add_argument("--json", action="store_true", dest="as_json")
    p_assess.add_argument("-o", "--output")

    p_plan = sub.add_parser("plan")
    p_plan.add_argument("target", nargs="?", default=".")
    p_plan.add_argument("--json", action="store_true", dest="as_json")
    p_plan.add_argument("-o", "--output")

    p_guard = sub.add_parser("guard")
    p_guard.add_argument("action", choices=["lock", "verify"])
    p_guard.add_argument("target", nargs="?", default=".")
    p_guard.add_argument("--against")
    p_guard.add_argument("--stateless", action="store_true")
    p_guard.add_argument("--allow-test-edits", action="store_true")
    p_guard.add_argument("--allow-fixture-update", action="store_true")
    p_guard.add_argument("--json", action="store_true", dest="as_json")
    p_guard.add_argument("-o", "--output")

    p_oracle = sub.add_parser("oracle")
    p_oracle.add_argument("--http", action="store_true")
    p_oracle.add_argument("--baseline")
    p_oracle.add_argument("--candidate")
    p_oracle.add_argument("--baseline-url")
    p_oracle.add_argument("--candidate-url")
    p_oracle.add_argument("--cases", required=True)
    p_oracle.add_argument("--redact", action="store_true")
    p_oracle.add_argument("--stderr", choices=["exact", "ignore", "normalized"], default="exact")
    p_oracle.add_argument("--scrub", action="append", default=[])
    p_oracle.add_argument("--repeat", type=int, default=1)
    p_oracle.add_argument("--float-tolerance", type=float, default=0.0)
    p_oracle.add_argument("--ignore-key-order", action="store_true")
    p_oracle.add_argument("--ignore-json-whitespace", action="store_true")
    p_oracle.add_argument("--compare-headers")
    p_oracle.add_argument("--timeout", type=int, default=15000)
    p_oracle.add_argument("--json", action="store_true", dest="as_json")
    p_oracle.add_argument("-o", "--output")

    p_mem = sub.add_parser("memory")
    p_mem.add_argument("action", choices=["add", "list", "remove"])
    p_mem.add_argument("target", nargs="?", default=".")
    p_mem.add_argument("--rule")
    p_mem.add_argument("--category")
    p_mem.add_argument("--trap")
    p_mem.add_argument("--evidence")
    p_mem.add_argument("--id")
    p_mem.add_argument("--json", action="store_true", dest="as_json")

    ns = parser.parse_args(args_list)
    if not ns.command:
        parser.print_help()
        return 0

    try:
        if ns.command == "assess":
            rep = assess_repository(ns.target)
            out = json.dumps(rep, indent=2) + "\n" if ns.as_json else format_assess_terminal(rep)
            _write_out(out, ns.output)
            return 0
        if ns.command == "plan":
            plan = build_migration_plan(ns.target)
            out = json.dumps(plan, indent=2) + "\n" if ns.as_json else format_plan_markdown(plan)
            _write_out(out, ns.output)
            return 0
        if ns.command == "guard":
            if ns.action == "lock":
                res = lock_guard(ns.target)
                out = json.dumps(res, indent=2) + "\n" if ns.as_json else f"Locked guard baseline: {res['lockPath']}\nTest files: {res['testFiles']} | Strict assertions: {res['strictAssertions']} | Fixtures: {res['fixtureCount']}\n"
                _write_out(out, ns.output)
                return 0
            res = verify_guard(
                ns.target,
                stateless=ns.stateless,
                allow_test_edits=ns.allow_test_edits,
                allow_fixture_update=ns.allow_fixture_update,
                against_ref=ns.against,
            )
            out = json.dumps(res, indent=2) + "\n" if ns.as_json else format_guard_terminal(res)
            _write_out(out, ns.output)
            return 0 if res["ok"] else 1
        if ns.command == "oracle":
            cases = load_cases_jsonl(ns.cases)
            if ns.http:
                hdrs = [h.strip().lower() for h in ns.compare_headers.split(",") if h.strip()] if ns.compare_headers else None
                rep = run_http_oracle(
                    baseline_url=ns.baseline_url or "",
                    candidate_url=ns.candidate_url or "",
                    cases=cases,
                    redact=ns.redact,
                    float_tolerance=ns.float_tolerance,
                    ignore_key_order=ns.ignore_key_order,
                    ignore_json_whitespace=ns.ignore_json_whitespace,
                    scrub_patterns=ns.scrub,
                    compare_headers=hdrs,
                    timeout_ms=ns.timeout,
                )
            else:
                rep = run_cli_oracle(
                    baseline_cmd=ns.baseline or "",
                    candidate_cmd=ns.candidate or "",
                    cases=cases,
                    redact=ns.redact,
                    float_tolerance=ns.float_tolerance,
                    ignore_key_order=ns.ignore_key_order,
                    ignore_json_whitespace=ns.ignore_json_whitespace,
                    stderr_mode=ns.stderr,
                    scrub_patterns=ns.scrub,
                    repeat=ns.repeat,
                    timeout_ms=ns.timeout,
                )
            out = json.dumps(rep, indent=2) + "\n" if ns.as_json else format_oracle_terminal(rep)
            _write_out(out, ns.output)
            return 0 if rep["ok"] else 1
        if ns.command == "memory":
            if ns.action == "add":
                res = add_memory_rule(ns.target, rule=ns.rule or "", category=ns.category, trap=ns.trap, evidence=ns.evidence)
                sys.stdout.write(json.dumps(res, indent=2) + "\n" if ns.as_json else f"{res['entry']['id']}: {res['entry']['rule']}\n")
                return 0
            if ns.action == "list":
                rules = list_memory_rules(ns.target)
                if ns.as_json:
                    sys.stdout.write(json.dumps({"rules": rules}, indent=2) + "\n")
                else:
                    sys.stdout.write("\n".join(f"{r['id']} [{r['category']}]: {r['rule']}" for r in rules) + ("\n" if rules else "No memory rules recorded.\n"))
                return 0
            if not ns.id:
                raise ValueError("Missing --id <MEM-XXX>.")
            res = remove_memory_rule(ns.target, ns.id)
            sys.stdout.write(json.dumps(res, indent=2) + "\n" if ns.as_json else f"Removed {ns.id}: {res['removed']}\n")
            return 0
    except Exception as exc:
        sys.stderr.write(f"Error: {exc}\n")
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
