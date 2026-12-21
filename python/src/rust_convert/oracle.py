from __future__ import annotations

import hashlib
import json
import os
import re
import secrets
import shlex
import statistics
import subprocess
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

from .assess import VERSION

_JSON_TOKEN_RE = re.compile(
    r'\s*(?P<string>"(?:\\.|[^"\\])*")'
    r"|\s*(?P<number>-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)"
    r"|\s*(?P<literal>true|false|null)"
    r"|\s*(?P<punct>[{}\[\]:,])"
    r"|\s*(?P<bad>\S)"
)


def _tokenize_json(text: str) -> list[tuple[str, str]] | None:
    tokens: list[tuple[str, str]] = []
    pos = 0
    n = len(text)
    while pos < n:
        m = _JSON_TOKEN_RE.match(text, pos)
        if not m:
            if text[pos:].strip():
                return None
            break
        kind = m.lastgroup
        if kind == "bad" or kind is None:
            return None
        tokens.append((kind, m.group(kind)))
        pos = m.end()
    return tokens if tokens else None


def _salted_hash(data: bytes, salt: str) -> str:
    return hashlib.sha256(f"{salt}:".encode("utf-8") + data).hexdigest()[:16]


def _first_diff_byte(a: bytes, b: bytes) -> int:
    limit = min(len(a), len(b))
    for i in range(limit):
        if a[i] != b[i]:
            return i
    return -1 if len(a) == len(b) else limit


def _parse_json_strict(text: str) -> tuple[bool, Any]:
    try:
        return True, json.loads(text)
    except Exception:
        return False, None


def _numbers_within_tolerance(a: Any, b: Any, tol: float) -> bool:
    if type(a) is bool or type(b) is bool:
        return a is b
    if isinstance(a, (int, float)) and isinstance(b, (int, float)):
        if tol <= 0:
            return a == b
        denom = max(abs(a), abs(b), 1.0)
        return abs(a - b) / denom <= tol
    if isinstance(a, list) and isinstance(b, list):
        return len(a) == len(b) and all(_numbers_within_tolerance(x, y, tol) for x, y in zip(a, b))
    if isinstance(a, dict) and isinstance(b, dict):
        if set(a.keys()) != set(b.keys()):
            return False
        return all(_numbers_within_tolerance(a[k], b[k], tol) for k in a)
    return a == b


def classify_byte_diff(
    baseline_bytes: bytes,
    candidate_bytes: bytes,
    *,
    redact: bool = False,
    salt: str = "",
    ignore_key_order: bool = False,
    ignore_json_whitespace: bool = False,
    float_tolerance: float = 0.0,
) -> dict[str, Any]:
    if baseline_bytes == candidate_bytes:
        return {"match": True, "diffClass": "EXACT_MATCH", "firstDiffByte": -1}

    first_byte = _first_diff_byte(baseline_bytes, candidate_bytes)
    effective_salt = salt or secrets.token_hex(8)
    base_info: dict[str, Any] = {
        "match": False,
        "firstDiffByte": first_byte,
        "baselineBytes": len(baseline_bytes),
        "candidateBytes": len(candidate_bytes),
        "baselineHash": _salted_hash(baseline_bytes, effective_salt),
        "candidateHash": _salted_hash(candidate_bytes, effective_salt),
    }

    try:
        b_text = baseline_bytes.decode("utf-8")
        c_text = candidate_bytes.decode("utf-8")
    except UnicodeDecodeError:
        return {**base_info, "diffClass": "RAW_BYTE_MISMATCH"}

    b_ok, b_val = _parse_json_strict(b_text)
    c_ok, c_val = _parse_json_strict(c_text)
    if not (b_ok and c_ok):
        return {**base_info, "diffClass": "RAW_BYTE_MISMATCH"}

    b_toks = _tokenize_json(b_text)
    c_toks = _tokenize_json(c_text)
    if b_toks is not None and c_toks is not None and b_toks == c_toks:
        if ignore_json_whitespace:
            return {"match": True, "diffClass": "JSON_WHITESPACE_MISMATCH", "firstDiffByte": first_byte}
        return {**base_info, "diffClass": "JSON_WHITESPACE_MISMATCH"}

    # Check exact token streams with same parsed structure to distinguish int64 / 1.0 vs 1 / ASCII escapes / key order
    if b_toks is not None and c_toks is not None and len(b_toks) == len(c_toks):
        only_num_lexeme = True
        has_num_diff = False
        only_str_escape = True
        has_str_diff = False
        for (bk, bv), (ck, cv) in zip(b_toks, c_toks):
            if (bk, bv) == (ck, cv):
                continue
            if bk == "number" and ck == "number":
                has_num_diff = True
                only_str_escape = False
                if float_tolerance > 0:
                    try:
                        bf, cf = float(bv), float(cv)
                        if abs(bf - cf) / max(abs(bf), abs(cf), 1.0) > float_tolerance:
                            only_num_lexeme = False
                    except ValueError:
                        only_num_lexeme = False
                elif bv != cv:
                    # Preserve exact int64 and 1.0 vs 1 distinction
                    if "." in bv or "." in cv or "e" in bv.lower() or "e" in cv.lower():
                        pass
                    else:
                        only_num_lexeme = False
            elif bk == "string" and ck == "string" and json.loads(bv) == json.loads(cv):
                has_str_diff = True
                only_num_lexeme = False
            else:
                only_num_lexeme = False
                only_str_escape = False
        if has_str_diff and only_str_escape:
            return {**base_info, "diffClass": "JSON_ASCII_ESCAPE_MISMATCH"}
        if has_num_diff and only_num_lexeme:
            if float_tolerance > 0:
                return {"match": True, "diffClass": "JSON_NUMERIC_FORMAT_MISMATCH", "firstDiffByte": first_byte}
            return {**base_info, "diffClass": "JSON_NUMERIC_FORMAT_MISMATCH"}

    if _numbers_within_tolerance(b_val, c_val, float_tolerance):
        # Same JSON value with different key order or whitespace/formatting
        if ignore_key_order:
            return {"match": True, "diffClass": "JSON_KEY_ORDER_MISMATCH", "firstDiffByte": first_byte}
        return {**base_info, "diffClass": "JSON_KEY_ORDER_MISMATCH"}

    return {**base_info, "diffClass": "JSON_VALUE_MISMATCH"}


def load_cases_jsonl(cases_path: str | Path) -> list[dict[str, Any]]:
    p = Path(cases_path)
    cases: list[dict[str, Any]] = []
    for idx, raw in enumerate(p.read_text("utf-8").splitlines(), 1):
        line = raw.strip()
        if not line:
            continue
        try:
            obj = json.loads(line)
        except json.JSONDecodeError:
            # Never leak raw payload excerpts in error messages
            raise ValueError(f"Invalid JSON on line {idx} of {p.name}.") from None
        if not isinstance(obj, dict):
            raise ValueError(f"Line {idx} of {p.name} must be a JSON object.")
        cases.append(obj)
    return cases


def _apply_scrubs(data: bytes, patterns: list[re.Pattern[str]]) -> bytes:
    if not patterns:
        return data
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError:
        return data
    for pat in patterns:
        text = pat.sub("<SCRUBBED>", text)
    return text.encode("utf-8")


def _split_cmd(cmd: str) -> list[str]:
    tokens = shlex.split(cmd, posix=(os.name != "nt"))
    if os.name == "nt":
        cleaned: list[str] = []
        for tok in tokens:
            if len(tok) >= 2 and tok[0] == tok[-1] and tok[0] in ('"', "'"):
                cleaned.append(tok[1:-1])
            else:
                cleaned.append(tok)
        return cleaned
    return tokens


def _exec_once(argv: list[str], stdin_bytes: bytes, timeout_s: float) -> tuple[int | None, bytes, bytes, float, str | None]:
    t0 = time.perf_counter()
    try:
        proc = subprocess.run(argv, input=stdin_bytes, capture_output=True, timeout=timeout_s, check=False)
        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        return proc.returncode, proc.stdout, proc.stderr, elapsed_ms, None
    except subprocess.TimeoutExpired:
        return None, b"", b"", (time.perf_counter() - t0) * 1000.0, "TIMEOUT"
    except OSError as exc:
        return None, b"", b"", (time.perf_counter() - t0) * 1000.0, f"SPAWN_ERROR: {exc.strerror or exc}"


def run_cli_oracle(
    *,
    baseline_cmd: str,
    candidate_cmd: str,
    cases: list[dict[str, Any]],
    redact: bool = False,
    float_tolerance: float = 0.0,
    ignore_key_order: bool = False,
    ignore_json_whitespace: bool = False,
    stderr_mode: str = "exact",
    scrub_patterns: list[str] | None = None,
    repeat: int = 1,
    timeout_ms: int = 15000,
) -> dict[str, Any]:
    if not baseline_cmd or not candidate_cmd:
        raise ValueError("Both --baseline and --candidate commands are required.")
    base_argv = _split_cmd(baseline_cmd)
    cand_argv = _split_cmd(candidate_cmd)
    scrubs = [re.compile(p) for p in (scrub_patterns or [])]
    salt = secrets.token_hex(8)
    timeout_s = max(0.05, timeout_ms / 1000.0)
    runs = max(1, int(repeat))

    passed = 0
    clusters: dict[str, dict[str, Any]] = {}
    base_times: list[float] = []
    cand_times: list[float] = []

    for idx, case in enumerate(cases, 1):
        cid = str(case.get("id", f"case-{idx}"))
        extra_args = [str(a) for a in case.get("args", [])] if isinstance(case.get("args"), list) else []
        raw_in = case.get("input", "")
        stdin_bytes = raw_in.encode("utf-8") if isinstance(raw_in, str) else json.dumps(raw_in).encode("utf-8")

        b_last = c_last = (None, b"", b"", 0.0, None)
        for _ in range(runs):
            b_last = _exec_once(base_argv + extra_args, stdin_bytes, timeout_s)
            c_last = _exec_once(cand_argv + extra_args, stdin_bytes, timeout_s)
            base_times.append(b_last[3])
            cand_times.append(c_last[3])

        b_rc, b_out, b_err, _, b_exc = b_last
        c_rc, c_out, c_err, _, c_exc = c_last

        if b_exc or c_exc:
            cls = f"EXEC_ERROR:{b_exc or 'OK'}_VS_{c_exc or 'OK'}"
            clusters.setdefault(cls, {"diffClass": cls, "count": 0, "cases": []})
            clusters[cls]["count"] += 1
            clusters[cls]["cases"].append(cid)
            continue

        if b_rc != c_rc:
            cls = f"EXIT_CODE_MISMATCH:{b_rc}_VS_{c_rc}"
            clusters.setdefault(cls, {"diffClass": cls, "count": 0, "cases": []})
            clusters[cls]["count"] += 1
            clusters[cls]["cases"].append(cid)
            continue

        b_clean = _apply_scrubs(b_out, scrubs)
        c_clean = _apply_scrubs(c_out, scrubs)
        diff = classify_byte_diff(
            b_clean,
            c_clean,
            redact=redact,
            salt=salt,
            ignore_key_order=ignore_key_order,
            ignore_json_whitespace=ignore_json_whitespace,
            float_tolerance=float_tolerance,
        )

        stderr_ok = True
        if stderr_mode == "exact":
            stderr_ok = _apply_scrubs(b_err, scrubs) == _apply_scrubs(c_err, scrubs)
        elif stderr_mode == "normalized":
            stderr_ok = b_err.strip() == c_err.strip()

        if diff["match"] and stderr_ok:
            passed += 1
        else:
            cls = diff["diffClass"] if not diff["match"] else "STDERR_MISMATCH"
            entry = clusters.setdefault(cls, {"diffClass": cls, "count": 0, "cases": [], "firstDiffByte": diff.get("firstDiffByte", -1)})
            entry["count"] += 1
            if len(entry["cases"]) < 10:
                entry["cases"].append(cid)

    total = len(cases)
    distinct = sorted(clusters.values(), key=lambda c: -c["count"])
    b_med = round(statistics.median(base_times), 2) if base_times else 0.0
    c_med = round(statistics.median(cand_times), 2) if cand_times else 0.0
    return {
        "tool": "rust-convert",
        "version": VERSION,
        "mode": "cli",
        "ok": passed == total,
        "redacted": redact,
        "totalCases": total,
        "passedCases": passed,
        "failedCases": total - passed,
        "parityPercent": round((passed / total) * 100.0, 2) if total else 100.0,
        "timing": {
            "baselineMedianMs": b_med,
            "candidateMedianMs": c_med,
            "speedupRatio": round(b_med / c_med, 2) if c_med > 0 else 0.0,
        },
        "distinctDifferences": distinct,
    }


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req: Any, fp: Any, code: int, msg: str, headers: Any, newurl: str) -> None:
        return None


def _http_fetch(url: str, method: str, headers: dict[str, str], body: bytes | None, timeout_s: float) -> tuple[int | None, dict[str, str], bytes, str | None]:
    opener = urllib.request.build_opener(_NoRedirectHandler())
    req = urllib.request.Request(url, data=body, headers=headers, method=method)
    try:
        with opener.open(req, timeout=timeout_s) as resp:
            hdrs = {k.lower(): v for k, v in resp.headers.items()}
            return resp.status, hdrs, resp.read(), None
    except urllib.error.HTTPError as err:
        hdrs = {k.lower(): v for k, v in err.headers.items()} if err.headers else {}
        return err.code, hdrs, err.read(), None
    except Exception as exc:
        return None, {}, b"", f"TRANSPORT_ERROR: {type(exc).__name__}"


def run_http_oracle(
    *,
    baseline_url: str,
    candidate_url: str,
    cases: list[dict[str, Any]],
    redact: bool = False,
    float_tolerance: float = 0.0,
    ignore_key_order: bool = False,
    ignore_json_whitespace: bool = False,
    scrub_patterns: list[str] | None = None,
    compare_headers: list[str] | None = None,
    timeout_ms: int = 15000,
) -> dict[str, Any]:
    if not baseline_url or not candidate_url:
        raise ValueError("Both --baseline-url and --candidate-url are required.")
    b_base = baseline_url.rstrip("/")
    c_base = candidate_url.rstrip("/")
    scrubs = [re.compile(p) for p in (scrub_patterns or [])]
    hdr_list = [h.lower() for h in (compare_headers or ["content-type", "location"])]
    salt = secrets.token_hex(8)
    timeout_s = max(0.05, timeout_ms / 1000.0)

    passed = 0
    clusters: dict[str, dict[str, Any]] = {}
    for idx, case in enumerate(cases, 1):
        cid = str(case.get("id", f"http-{idx}"))
        method = str(case.get("method", "GET")).upper()
        req_path = str(case.get("path", "/"))
        if not req_path.startswith("/"):
            req_path = "/" + req_path
        req_headers = {str(k): str(v) for k, v in (case.get("headers") or {}).items()}
        raw_body = case.get("body")
        body_bytes = None
        if raw_body is not None:
            body_bytes = raw_body.encode("utf-8") if isinstance(raw_body, str) else json.dumps(raw_body).encode("utf-8")

        b_st, b_hdr, b_body, b_err = _http_fetch(b_base + req_path, method, req_headers, body_bytes, timeout_s)
        c_st, c_hdr, c_body, c_err = _http_fetch(c_base + req_path, method, req_headers, body_bytes, timeout_s)

        if b_err or c_err:
            cls = f"HTTP_TRANSPORT_ERROR:{b_err or 'OK'}_VS_{c_err or 'OK'}"
            clusters.setdefault(cls, {"diffClass": cls, "count": 0, "cases": []})
            clusters[cls]["count"] += 1
            clusters[cls]["cases"].append(cid)
            continue

        if b_st != c_st:
            cls = f"HTTP_STATUS_MISMATCH:{b_st}_VS_{c_st}"
            clusters.setdefault(cls, {"diffClass": cls, "count": 0, "cases": []})
            clusters[cls]["count"] += 1
            clusters[cls]["cases"].append(cid)
            continue

        hdr_diff = next((h for h in hdr_list if b_hdr.get(h) != c_hdr.get(h)), None)
        if hdr_diff is not None:
            cls = f"HTTP_HEADER_MISMATCH:{hdr_diff}"
            clusters.setdefault(cls, {"diffClass": cls, "count": 0, "cases": []})
            clusters[cls]["count"] += 1
            clusters[cls]["cases"].append(cid)
            continue

        diff = classify_byte_diff(
            _apply_scrubs(b_body, scrubs),
            _apply_scrubs(c_body, scrubs),
            redact=redact,
            salt=salt,
            ignore_key_order=ignore_key_order,
            ignore_json_whitespace=ignore_json_whitespace,
            float_tolerance=float_tolerance,
        )
        if diff["match"]:
            passed += 1
        else:
            cls = diff["diffClass"]
            entry = clusters.setdefault(cls, {"diffClass": cls, "count": 0, "cases": [], "firstDiffByte": diff.get("firstDiffByte", -1)})
            entry["count"] += 1
            if len(entry["cases"]) < 10:
                entry["cases"].append(cid)

    total = len(cases)
    return {
        "tool": "rust-convert",
        "version": VERSION,
        "mode": "http",
        "ok": passed == total,
        "redacted": redact,
        "totalCases": total,
        "passedCases": passed,
        "failedCases": total - passed,
        "parityPercent": round((passed / total) * 100.0, 2) if total else 100.0,
        "distinctDifferences": sorted(clusters.values(), key=lambda c: -c["count"]),
    }


def format_oracle_terminal(report: dict[str, Any]) -> str:
    lines = [
        f"rust-convert oracle ({report['mode']}) v{report['version']}",
        f"Result: {'PASS' if report['ok'] else 'FAIL'} | Parity: {report['passedCases']}/{report['totalCases']} ({report['parityPercent']}%)",
    ]
    if "timing" in report:
        t = report["timing"]
        lines.append(f"Timing: baseline median={t['baselineMedianMs']}ms | candidate median={t['candidateMedianMs']}ms | ratio={t['speedupRatio']}x")
    for c in report["distinctDifferences"]:
        lines.append(f"  [{c['diffClass']}] count={c['count']} cases={','.join(c['cases'][:5])}")
    return "\n".join(lines) + "\n"
