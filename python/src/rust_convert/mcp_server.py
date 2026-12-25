from __future__ import annotations

import json
import sys
from typing import Any

from .assess import VERSION, assess_repository, build_migration_plan, format_assess_terminal, format_plan_markdown
from .guard import format_guard_terminal, verify_guard
from .memory import add_memory_rule, list_memory_rules, remove_memory_rule
from .oracle import format_oracle_terminal, load_cases_jsonl, run_cli_oracle, run_http_oracle

SUPPORTED_PROTOCOL_VERSIONS = ("2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05")
DEFAULT_PROTOCOL_VERSION = "2025-06-18"

READ_ONLY_ANNOTATIONS = {
    "readOnlyHint": True,
    "destructiveHint": False,
    "idempotentHint": True,
    "openWorldHint": False,
}

MCP_TOOLS = [
    {
        "name": "assess_rust_portability",
        "description": "Analyze a repository across 11 languages and classify units into port-hot-path, port-batch-ffi, keep-in-host, or blocked.",
        "annotations": READ_ONLY_ANNOTATIONS,
        "inputSchema": {"type": "object", "properties": {"path": {"type": "string"}}},
    },
    {
        "name": "plan_rust_migration",
        "description": "Generate a wave-ordered Rust migration plan with Keep-in-Host ledger and crate substitution matrix.",
        "annotations": READ_ONLY_ANNOTATIONS,
        "inputSchema": {"type": "object", "properties": {"path": {"type": "string"}}},
    },
    {
        "name": "verify_test_guard",
        "description": "Verify test assertions were not weakened and golden fixtures match their locked SHA-256 baseline.",
        "annotations": READ_ONLY_ANNOTATIONS,
        "inputSchema": {
            "type": "object",
            "properties": {
                "path": {"type": "string"},
                "against": {"type": "string"},
                "stateless": {"type": "boolean"},
                "allow_test_edits": {"type": "boolean"},
                "allow_fixture_update": {"type": "boolean"},
            },
        },
    },
    {
        "name": "run_diff_oracle",
        "description": "Run CLI or HTTP differential parity checks with exact JSON tokenization and --redact support.",
        "annotations": {"readOnlyHint": True, "destructiveHint": False, "idempotentHint": True, "openWorldHint": True},
        "inputSchema": {
            "type": "object",
            "required": ["cases_path"],
            "properties": {
                "mode": {"type": "string", "enum": ["cli", "http"]},
                "cases_path": {"type": "string"},
                "baseline_cmd": {"type": "string"},
                "candidate_cmd": {"type": "string"},
                "baseline_url": {"type": "string"},
                "candidate_url": {"type": "string"},
                "redact": {"type": "boolean"},
                "stderr_mode": {"type": "string", "enum": ["exact", "ignore", "normalized"]},
                "scrub": {"type": "array", "items": {"type": "string"}},
                "repeat": {"type": "integer"},
                "ignore_key_order": {"type": "boolean"},
                "ignore_json_whitespace": {"type": "boolean"},
                "float_tolerance": {"type": "number"},
                "compare_headers": {"type": "array", "items": {"type": "string"}},
                "timeout_ms": {"type": "integer"},
            },
        },
    },
    {
        "name": "manage_memory_rules",
        "description": "List, add, or remove Loop-3 migration invariants stored in .rust-convert/memory.json.",
        "annotations": {"readOnlyHint": False, "destructiveHint": False, "idempotentHint": True, "openWorldHint": False},
        "inputSchema": {
            "type": "object",
            "properties": {
                "action": {"type": "string", "enum": ["list", "add", "remove"]},
                "path": {"type": "string"},
                "rule": {"type": "string"},
                "category": {"type": "string"},
                "trap": {"type": "string"},
                "evidence": {"type": "string"},
                "id": {"type": "string"},
            },
        },
    },
]


def _call_tool(name: str, args: dict[str, Any]) -> dict[str, Any] | None:
    try:
        if name == "assess_rust_portability":
            rep = assess_repository(args.get("path") or ".")
            return {"content": [{"type": "text", "text": format_assess_terminal(rep)}], "structuredContent": rep, "isError": False}
        if name == "plan_rust_migration":
            plan = build_migration_plan(args.get("path") or ".")
            return {"content": [{"type": "text", "text": format_plan_markdown(plan)}], "structuredContent": plan, "isError": False}
        if name == "verify_test_guard":
            res = verify_guard(
                args.get("path") or ".",
                stateless=bool(args.get("stateless", False)),
                allow_test_edits=bool(args.get("allow_test_edits", False)),
                allow_fixture_update=bool(args.get("allow_fixture_update", False)),
                against_ref=args.get("against") or None,
            )
            return {"content": [{"type": "text", "text": format_guard_terminal(res)}], "structuredContent": res, "isError": not res["ok"]}
        if name == "run_diff_oracle":
            cases_path = args.get("cases_path")
            if not isinstance(cases_path, str) or not cases_path.strip():
                return {"content": [{"type": "text", "text": "Error: cases_path is required."}], "isError": True}
            cases = load_cases_jsonl(cases_path)
            redact = args.get("redact", True) is not False
            scrub = [s for s in args.get("scrub", []) if isinstance(s, str)] if isinstance(args.get("scrub"), list) else []
            compare_headers = (
                [h.lower() for h in args.get("compare_headers", []) if isinstance(h, str)]
                if isinstance(args.get("compare_headers"), list)
                else None
            )
            stderr_mode = args.get("stderr_mode") if args.get("stderr_mode") in ("exact", "ignore", "normalized") else "exact"
            timeout_ms = int(args["timeout_ms"]) if isinstance(args.get("timeout_ms"), (int, float)) and args["timeout_ms"] > 0 else 15000
            float_tolerance = float(args["float_tolerance"]) if isinstance(args.get("float_tolerance"), (int, float)) and args["float_tolerance"] >= 0 else 0.0
            repeat = int(args["repeat"]) if isinstance(args.get("repeat"), int) and args["repeat"] >= 1 else 1
            if args.get("mode") == "http":
                rep = run_http_oracle(
                    baseline_url=args.get("baseline_url", ""),
                    candidate_url=args.get("candidate_url", ""),
                    cases=cases,
                    redact=redact,
                    float_tolerance=float_tolerance,
                    ignore_key_order=bool(args.get("ignore_key_order", False)),
                    ignore_json_whitespace=bool(args.get("ignore_json_whitespace", False)),
                    scrub_patterns=scrub,
                    compare_headers=compare_headers,
                    timeout_ms=timeout_ms,
                )
            else:
                rep = run_cli_oracle(
                    baseline_cmd=args.get("baseline_cmd", ""),
                    candidate_cmd=args.get("candidate_cmd", ""),
                    cases=cases,
                    redact=redact,
                    float_tolerance=float_tolerance,
                    ignore_key_order=bool(args.get("ignore_key_order", False)),
                    ignore_json_whitespace=bool(args.get("ignore_json_whitespace", False)),
                    stderr_mode=stderr_mode,
                    scrub_patterns=scrub,
                    repeat=repeat,
                    timeout_ms=timeout_ms,
                )
            return {"content": [{"type": "text", "text": format_oracle_terminal(rep)}], "structuredContent": rep, "isError": not rep["ok"]}
        if name == "manage_memory_rules":
            target = args.get("path") or "."
            action = args.get("action") or "list"
            if action == "list":
                rules = list_memory_rules(target)
                txt = "\n".join(f"{r['id']} [{r['category']}]: {r['rule']}" for r in rules) or "No memory rules recorded."
                return {"content": [{"type": "text", "text": txt}], "structuredContent": {"rules": rules}, "isError": False}
            if action == "add":
                res = add_memory_rule(
                    target,
                    rule=args.get("rule", ""),
                    category=args.get("category"),
                    trap=args.get("trap"),
                    evidence=args.get("evidence"),
                )
                return {"content": [{"type": "text", "text": f"{res['entry']['id']}: {res['entry']['rule']}"}], "structuredContent": res, "isError": False}
            if action == "remove":
                res = remove_memory_rule(target, str(args.get("id", "")))
                return {"content": [{"type": "text", "text": f"Removed={res['removed']}"}], "structuredContent": res, "isError": False}
            return {"content": [{"type": "text", "text": f"Unknown action: {action}"}], "isError": True}
        return None
    except Exception as exc:
        return {"content": [{"type": "text", "text": f"Error: {exc}"}], "isError": True}


def handle_mcp_request(msg: Any) -> dict[str, Any] | None:
    if not isinstance(msg, dict) or msg.get("jsonrpc") != "2.0" or not isinstance(msg.get("method"), str):
        return {"jsonrpc": "2.0", "id": None, "error": {"code": -32600, "message": "Invalid Request"}}
    method = msg["method"]
    has_id = "id" in msg and msg["id"] is not None
    req_id = msg.get("id")
    params = msg.get("params") if isinstance(msg.get("params"), dict) else {}

    if method in ("notifications/initialized", "notifications/cancelled"):
        return None
    if method == "initialize":
        req_ver = params.get("protocolVersion", "")
        ver = req_ver if req_ver in SUPPORTED_PROTOCOL_VERSIONS else DEFAULT_PROTOCOL_VERSION
        return {
            "jsonrpc": "2.0",
            "id": req_id,
            "result": {
                "protocolVersion": ver,
                "capabilities": {"tools": {}},
                "serverInfo": {"name": "rust-convert", "version": VERSION},
            },
        }
    if method == "ping":
        return {"jsonrpc": "2.0", "id": req_id, "result": {}} if has_id else None
    if method == "tools/list":
        return {"jsonrpc": "2.0", "id": req_id, "result": {"tools": MCP_TOOLS}}
    if method == "tools/call":
        tname = params.get("name")
        if not isinstance(tname, str) or not tname:
            return {"jsonrpc": "2.0", "id": req_id, "error": {"code": -32602, "message": "Missing tool name"}}
        targs = params.get("arguments") if isinstance(params.get("arguments"), dict) else {}
        res = _call_tool(tname, targs)
        if res is None:
            return {"jsonrpc": "2.0", "id": req_id, "error": {"code": -32602, "message": f"Unknown tool: {tname}"}}
        return {"jsonrpc": "2.0", "id": req_id, "result": res}
    if not has_id:
        return None
    return {"jsonrpc": "2.0", "id": req_id, "error": {"code": -32601, "message": f"Method not found: {method}"}}


def _write_framed(out_stream: Any, payload: dict[str, Any], content_length: bool) -> None:
    body = json.dumps(payload).encode("utf-8")
    if content_length:
        out_stream.write(f"Content-Length: {len(body)}\r\n\r\n".encode("ascii") + body)
    else:
        out_stream.write(body + b"\n")
    out_stream.flush()


def serve_streams(in_stream: Any, out_stream: Any) -> int:
    while True:
        raw = in_stream.readline()
        if not raw:
            break
        line_bytes = raw.strip()
        if not line_bytes:
            continue
        low = line_bytes.lower()
        if low.startswith(b"content-length:"):
            try:
                content_len = int(line_bytes.split(b":", 1)[1].strip())
            except ValueError:
                continue
            while True:
                hdr = in_stream.readline()
                if not hdr or hdr.strip() == b"":
                    break
            body_bytes = in_stream.read(content_len)
            if not body_bytes:
                break
            try:
                msg = json.loads(body_bytes.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError) as exc:
                _write_framed(out_stream, {"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": f"Parse error: {exc}"}}, True)
                continue
            resp = handle_mcp_request(msg)
            if resp is not None:
                _write_framed(out_stream, resp, True)
            continue

        try:
            msg = json.loads(line_bytes.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            _write_framed(out_stream, {"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": f"Parse error: {exc}"}}, False)
            continue
        resp = handle_mcp_request(msg)
        if resp is not None:
            _write_framed(out_stream, resp, False)
    return 0


def serve_stdio() -> int:
    return serve_streams(sys.stdin.buffer, sys.stdout.buffer)
