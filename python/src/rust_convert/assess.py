from __future__ import annotations

import os
import re
import time
from pathlib import Path
from typing import Any

VERSION = "1.1.0"
MAX_SCAN_FILE_BYTES = 1024 * 1024

ALWAYS_IGNORE_DIRS = {
    ".git", ".hg", ".svn", ".rust-convert", "node_modules", ".next", ".nuxt",
    ".svelte-kit", ".venv", "venv", "__pycache__", ".mypy_cache", ".pytest_cache",
    ".ruff_cache", ".tox", "vendor", "Pods", ".gradle", ".idea", ".vscode",
    "coverage", ".turbo", ".cache", "third_party",
}

BUILD_OUTPUT_DIRS = {"dist", "build", "target", "out", ".output", "storybook-static"}

EXT_TO_LANG: dict[str, str] = {
    ".py": "python", ".pyi": "python",
    ".ts": "typescript", ".js": "typescript", ".mjs": "typescript", ".cjs": "typescript",
    ".tsx": "ui", ".jsx": "ui", ".vue": "ui", ".svelte": "ui", ".astro": "ui",
    ".css": "ui", ".scss": "ui", ".less": "ui", ".html": "ui",
    ".go": "go",
    ".java": "java",
    ".kt": "kotlin", ".kts": "kotlin",
    ".c": "c_cpp", ".h": "c_cpp", ".cc": "c_cpp", ".cpp": "c_cpp", ".cxx": "c_cpp", ".hpp": "c_cpp",
    ".cs": "csharp",
    ".rb": "ruby",
    ".php": "php",
    ".swift": "swift",
    ".ps1": "powershell", ".psm1": "powershell",
    ".rs": "rust",
}

LANG_SPECS: dict[str, dict[str, str]] = {
    "python": {"bridge": "PyO3 (maturin)", "wholeAppMode": "standalone binary / axum or clap front-door"},
    "typescript": {"bridge": "napi-rs / wasm-bindgen", "wholeAppMode": "standalone Rust service or napi-rs front-door"},
    "go": {"bridge": "cgo or gRPC boundary", "wholeAppMode": "standalone Rust binary/service"},
    "java": {"bridge": "JNI / Panama FFM", "wholeAppMode": "standalone Rust service"},
    "kotlin": {"bridge": "JNI / UniFFI", "wholeAppMode": "standalone Rust service"},
    "c_cpp": {"bridge": "extern \"C\" / cxx", "wholeAppMode": "incremental Rust staticlib/binary"},
    "csharp": {"bridge": "P/Invoke (csbindgen)", "wholeAppMode": "standalone Rust service"},
    "ruby": {"bridge": "Magnus / Rutie", "wholeAppMode": "standalone Rust service"},
    "php": {"bridge": "ext-php-rs", "wholeAppMode": "standalone Rust service"},
    "swift": {"bridge": "UniFFI / C ABI", "wholeAppMode": "Rust staticlib behind Swift wrapper"},
    "powershell": {"bridge": "CLI subprocess", "wholeAppMode": "standalone Rust CLI binary"},
}

HOST_ONLY_DEPS: dict[str, set[str]] = {
    "python": {"django", "flask", "fastapi", "sqlalchemy", "alembic", "celery", "pytest", "torch", "tensorflow", "jax", "numba"},
    "typescript": {"react", "react-dom", "next", "vue", "svelte", "angular", "prisma", "typeorm", "sequelize", "express"},
}

DEP_CRATE_MAP: dict[str, dict[str, str]] = {
    "requests": {"crate": "reqwest", "notes": "Match TLS roots, timeout, and redirect defaults."},
    "httpx": {"crate": "reqwest", "notes": "Verify HTTP/2 and proxy behavior."},
    "pydantic": {"crate": "serde + validator", "notes": "Preserve coercion vs strict validation."},
    "orjson": {"crate": "serde_json", "notes": "Check ensure_ascii and float formatting."},
    "regex": {"crate": "regex / fancy-regex", "notes": "Use fancy-regex if lookaround/backref is present."},
    "numpy": {"crate": "keep-in-host / ndarray", "notes": "Compiled BLAS/C ops rarely benefit from porting."},
    "django": {"crate": "keep-in-host", "notes": "Host ORM/admin framework; isolate pure hot paths only."},
    "express": {"crate": "axum", "notes": "Preserve status codes, header casing, and error bodies."},
    "zod": {"crate": "serde + garde", "notes": "Match error payload shape."},
}

LOOP_RE = re.compile(r"\b(?:for|while|loop)\b")
FUNC_RE = re.compile(r"\b(?:def|function|fn|func|sub)\s+[A-Za-z_]\w*")
COMPUTE_RE = re.compile(
    r"(?:\b(?:bytearray|memoryview|struct\.pack|struct\.unpack|zlib|gzip|hashlib|hmac|sha256|blake2|crc32|"
    r"TextEncoder|TextDecoder|Uint8Array|DataView|ArrayBuffer|Buffer\.from|crypto\.createHash|"
    r"charCodeAt|codePointAt|encode|decode|tokenize|lexer|parser|compress|decompress)\b|"
    r"<<|>>|\^=|\|=|&=|\+=|\*=)"
)
PY_FLOOR_RE = re.compile(r"[^/:]//[^=]")
IO_ORCH_RE = re.compile(
    r"\b(?:subprocess\.|os\.walk|os\.listdir|shutil\.|fs\.(?:readFile|writeFile|readdir|mkdir|rm|copyFile|stat)|"
    r"spawnSync|execFile|child_process|argparse|click\.|commander)\b"
)

TRAP_SPECS: list[dict[str, Any]] = [
    {"id": "PY-JSON-ASCII", "severity": "high", "langs": {"python"}, "category": "byte-parity", "custom": "py_json_ascii"},
    {"id": "PY-FLOOR-DIV", "severity": "high", "langs": {"python"}, "category": "numeric-parity",
     "re": re.compile(r"(?:[^/:]//[^=]|(?<![\"'])\s%\s(?![\"']))"), "suppress": re.compile(r"(?:\"[^\"]*\"|'[^']*')\s*%")},
    {"id": "PY-BANKER-ROUND", "severity": "medium", "langs": {"python"}, "category": "numeric-parity",
     "re": re.compile(r"\bround\s*\(")},
    {"id": "PY-BIGINT", "severity": "medium", "langs": {"python"}, "category": "numeric-parity",
     "re": re.compile(r"(?:[\w)\]]\s*\*\*\s*[\w(\d]|<<\s*(?:[3-9]\d|\d{3,})|\b\d{19,}\b)")},
    {"id": "ALREADY-COMPILED", "severity": "high", "langs": {"python"}, "category": "keep-signal",
     "re": re.compile(r"(?:(?:^|\s)@(?:njit|jit|vectorize)\b|\b(?:numba|cython|torch|tensorflow|jax)\b|\bnp\.(?:dot|matmul|einsum|fft|linalg|convolve)\b)")},
    {"id": "JS-UTF16-INDEX", "severity": "high", "langs": {"typescript"}, "category": "byte-parity",
     "re": re.compile(r"\.(?:charCodeAt|codePointAt|substring|substr|slice|indexOf|lastIndexOf)\s*\(")},
    {"id": "JS-LOOSE-COERCION", "severity": "medium", "langs": {"typescript"}, "category": "type-parity",
     "re": re.compile(r"[^=!<>]==[^=]|[^!]!=[^=]")},
    {"id": "REGEX-BACKREF", "severity": "high",
     "langs": {"python", "typescript", "go", "java", "kotlin", "csharp", "ruby", "php", "swift"},
     "category": "dependency-parity", "keep_strings": True,
     "re": re.compile(r"\(\?(?:=|!|<=|<!)|\\[1-9]\b")},
    {"id": "DYNAMIC-CODE", "severity": "critical",
     "langs": {"python", "typescript", "ruby", "php", "java", "csharp", "powershell"},
     "category": "blocker", "custom": "dynamic_code"},
    {"id": "DYNAMIC-ATTR", "severity": "medium", "langs": {"python"}, "category": "type-parity",
     "re": re.compile(r"\b(?:setattr|delattr)\s*\(")},
    {"id": "FFI-CHATTER-STREAM", "severity": "high",
     "langs": {"python", "typescript", "ruby", "java", "go", "php", "csharp"},
     "category": "ffi-economics", "keep_strings": True,
     "re": re.compile(r"(?:for\s+(?:(?:const|let|var)\s+)?(?:chunk|token|delta|event|packet|frame|msg|message)\s+(?:in|of)\b|\basync\s+for\b|\b(?:ReadableStream|TransformStream|EventSource|ServerSentEvent)\b|text/event-stream|\bsse_(?:stream|parser|event|chunk)\b)", re.I)},
    {"id": "ORDERED-MAP", "severity": "medium", "langs": {"python", "typescript", "ruby", "php"}, "category": "byte-parity",
     "re": re.compile(r"\b(?:OrderedDict|sort_keys\s*=\s*True|Object\.keys|JSON\.stringify)\b")},
    {"id": "ORM-CRUD-GLUE", "severity": "medium",
     "langs": {"python", "typescript", "java", "csharp", "ruby", "php"}, "category": "keep-signal",
     "re": re.compile(r"(?:\b(?:models\.Model|django\.db|Session\.query|prisma\.|@Entity|ActiveRecord::Base|Eloquent)\b|\.objects\.(?:filter|get|create|all)\s*\()")},
    {"id": "GLOBAL-STATE", "severity": "medium",
     "langs": {"python", "typescript", "go", "java", "ruby", "php", "csharp"}, "category": "state-parity",
     "re": re.compile(r"\b(?:os\.environ|process\.env|ENV\[|System\.getenv)\b")},
    {"id": "TIME-RANDOM", "severity": "low",
     "langs": {"python", "typescript", "go", "java", "ruby", "php", "csharp"}, "category": "determinism",
     "re": re.compile(r"\b(?:datetime\.now|time\.time|random\.|Math\.random|new\s+Date\s*\(|Date\.now|uuid4)\b")},
]

_PY_DYNAMIC_RE = re.compile(r"\b(?:eval|exec|compile)\s*\(|importlib\.import_module\s*\(|__import__\s*\(")
_JS_DYNAMIC_RE = re.compile(r"\beval\s*\(|\bnew\s+Function\s*\(")
_OTHER_DYNAMIC_RE = re.compile(r"\b(?:instance_eval|class_eval|Invoke-Expression|MethodInfo\.Invoke)\b")
_PY_IMPORT_RE = re.compile(r"^\s*(?:from\s+([.\w]+)\s+import|import\s+([\w.,\s]+))", re.M)
_JS_IMPORT_RE = re.compile(r"""(?:from\s+["']([^"']+)["']|require\s*\(\s*["']([^"']+)["']\s*\))""")


def strip_code_noise(content: str, lang: str, strip_strings: bool = True) -> str:
    """Strip comments and optionally string literals while preserving line count."""
    out: list[str] = []
    n = len(content)
    i = 0
    is_hash = lang in {"python", "ruby", "powershell"}
    while i < n:
        ch = content[i]
        nxt = content[i + 1] if i + 1 < n else ""
        if is_hash and ch == "#":
            while i < n and content[i] != "\n":
                i += 1
            continue
        if not is_hash and ch == "/" and nxt == "/":
            while i < n and content[i] != "\n":
                i += 1
            continue
        if not is_hash and ch == "/" and nxt == "*":
            i += 2
            while i < n - 1 and not (content[i] == "*" and content[i + 1] == "/"):
                if content[i] == "\n":
                    out.append("\n")
                i += 1
            i += 2
            continue
        if lang == "python" and content[i : i + 3] in ('"""', "'''"):
            delim = content[i : i + 3]
            i += 3
            if not strip_strings:
                out.append(delim)
            while i < n and content[i : i + 3] != delim:
                if content[i] == "\\":
                    if not strip_strings:
                        out.append(content[i : i + 2])
                    i += 2
                    continue
                if content[i] == "\n":
                    out.append("\n")
                elif not strip_strings:
                    out.append(content[i])
                i += 1
            if i < n:
                if not strip_strings:
                    out.append(delim)
                i += 3
            continue
        if ch in ('"', "'", "`"):
            quote = ch
            i += 1
            out.append(quote if not strip_strings else " ")
            while i < n and content[i] != quote:
                if content[i] == "\\":
                    if not strip_strings and i + 1 < n:
                        out.append(content[i : i + 2])
                    i += 2
                    continue
                if content[i] == "\n":
                    out.append("\n")
                    if quote != "`":
                        break
                elif not strip_strings:
                    out.append(content[i])
                i += 1
            if i < n and content[i] == quote:
                out.append(quote if not strip_strings else " ")
                i += 1
            continue
        out.append(ch)
        i += 1
    return "".join(out)


def _load_ignore_prefixes(root: Path) -> list[str]:
    ignore_file = root / ".rustconvertignore"
    if not ignore_file.is_file():
        return []
    prefixes: list[str] = []
    for raw in ignore_file.read_text("utf-8", errors="ignore").splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        prefixes.append(line.rstrip("/").replace("\\", "/"))
    return prefixes


def _is_test_file(rel: str) -> bool:
    low = rel.lower()
    parts = low.split("/")
    base = parts[-1]
    if any(p in {"test", "tests", "__tests__", "spec", "specs"} for p in parts[:-1]):
        return True
    return bool(
        re.search(r"(?:^test_|_test\.|\.test\.|\.spec\.|tests\.py$|_tests\.rs$)", base)
    )


def scan_file_traps(content: str, lang: str, rel_path: str) -> list[dict[str, Any]]:
    stripped_all = strip_code_noise(content, lang, strip_strings=True)
    stripped_comments = strip_code_noise(content, lang, strip_strings=False)
    lines_all = stripped_all.splitlines()
    lines_cmt = stripped_comments.splitlines()
    found: list[dict[str, Any]] = []

    for rule in TRAP_SPECS:
        if lang not in rule["langs"]:
            continue
        hits: list[str] = []
        custom = rule.get("custom")
        if custom == "py_json_ascii":
            for idx, line in enumerate(lines_cmt, 1):
                if "json.dumps(" in line or "json.dump(" in line:
                    if not re.search(r"ensure_ascii\s*=\s*False", line):
                        hits.append(f"{rel_path}:{idx}")
        elif custom == "dynamic_code":
            pat = _PY_DYNAMIC_RE if lang == "python" else (_JS_DYNAMIC_RE if lang == "typescript" else _OTHER_DYNAMIC_RE)
            for idx, line in enumerate(lines_all, 1):
                if pat.search(line):
                    hits.append(f"{rel_path}:{idx}")
        else:
            src_lines = lines_cmt if rule.get("keep_strings") else lines_all
            pat = rule["re"]
            sup = rule.get("suppress")
            for idx, line in enumerate(src_lines, 1):
                if sup and sup.search(line):
                    continue
                if pat.search(line):
                    hits.append(f"{rel_path}:{idx}")
        if hits:
            found.append({
                "id": rule["id"],
                "severity": rule["severity"],
                "category": rule["category"],
                "count": len(hits),
                "samples": hits[:3],
            })
    return found


def _derive_unit_id(rel_path: str) -> str:
    parts = rel_path.split("/")
    stem = Path(parts[-1]).stem
    if len(parts) == 1:
        return stem
    if parts[0] in {"src", "lib", "pkg", "app", "core"} and len(parts) == 2:
        return f"{parts[0]}/{stem}"
    if len(parts) >= 2:
        return f"{parts[0]}/{parts[1]}"
    return stem


def _extract_imports(content: str, lang: str) -> tuple[list[str], set[str]]:
    internal: list[str] = []
    external: set[str] = set()
    if lang == "python":
        for m in _PY_IMPORT_RE.finditer(content):
            mod = m.group(1) or m.group(2)
            if not mod:
                continue
            for item in mod.split(","):
                name = item.strip().split(" as ")[0].strip()
                if not name:
                    continue
                if name.startswith("."):
                    internal.append(name)
                else:
                    top = name.split(".")[0]
                    external.add(top.lower())
                    internal.append(name)
    elif lang == "typescript":
        for m in _JS_IMPORT_RE.finditer(content):
            spec = m.group(1) or m.group(2)
            if not spec:
                continue
            if spec.startswith("."):
                internal.append(spec)
            else:
                top = spec.split("/")[0]
                external.add(top.lower())
    return internal, external


def assess_repository(root_dir: str | Path, max_files: int = 5000) -> dict[str, Any]:
    started = time.monotonic()
    root = Path(root_dir).resolve()
    ignores = _load_ignore_prefixes(root)

    all_files: list[tuple[str, Path]] = []
    truncated = False
    for cur_root, dirs, files in os.walk(root):
        cur_path = Path(cur_root)
        rel_dir = cur_path.relative_to(root).as_posix()
        if rel_dir == ".":
            rel_dir = ""
        kept_dirs = []
        for d in sorted(dirs):
            if d in ALWAYS_IGNORE_DIRS or d in BUILD_OUTPUT_DIRS:
                continue
            cand = f"{rel_dir}/{d}" if rel_dir else d
            if any(cand == p or cand.startswith(f"{p}/") for p in ignores):
                continue
            kept_dirs.append(d)
        dirs[:] = kept_dirs
        for fname in sorted(files):
            rel = f"{rel_dir}/{fname}" if rel_dir else fname
            if any(rel == p or rel.startswith(f"{p}/") for p in ignores):
                continue
            all_files.append((rel, cur_path / fname))
            if len(all_files) >= max_files:
                truncated = True
                break
        if truncated:
            break

    units_map: dict[str, dict[str, Any]] = {}
    lang_counts: dict[str, int] = {}
    test_contents: list[tuple[str, str]] = []
    source_files = 0
    test_files = 0
    ui_files = 0
    total_loc = 0

    for rel, abs_path in all_files:
        lang = EXT_TO_LANG.get(abs_path.suffix.lower())
        if not lang:
            continue
        try:
            if abs_path.stat().st_size > MAX_SCAN_FILE_BYTES:
                continue
            content = abs_path.read_text("utf-8", errors="ignore")
        except OSError:
            continue

        if lang != "ui" and _is_test_file(rel):
            test_files += 1
            test_contents.append((rel, content))
            continue

        source_files += 1
        loc = sum(1 for ln in content.splitlines() if ln.strip())
        total_loc += loc
        if lang == "ui":
            ui_files += 1
        else:
            lang_counts[lang] = lang_counts.get(lang, 0) + 1

        uid = _derive_unit_id(rel)
        bucket = units_map.setdefault(uid, {
            "id": uid,
            "lang_votes": {},
            "files": [],
            "loc": 0,
            "functions": 0,
            "loops": 0,
            "compute_primitives": 0,
            "io_hits": 0,
            "ui_files": 0,
            "traps": {},
            "external_deps": set(),
        })
        bucket["files"].append(rel)
        bucket["lang_votes"][lang] = bucket["lang_votes"].get(lang, 0) + loc
        bucket["loc"] += loc
        if lang == "ui":
            bucket["ui_files"] += 1
        elif lang != "rust":
            code_only = strip_code_noise(content, lang, strip_strings=True)
            bucket["loops"] += len(LOOP_RE.findall(code_only))
            bucket["compute_primitives"] += len(COMPUTE_RE.findall(code_only))
            if lang == "python":
                bucket["compute_primitives"] += len(PY_FLOOR_RE.findall(code_only))
            bucket["functions"] += len(FUNC_RE.findall(code_only))
            bucket["io_hits"] += len(IO_ORCH_RE.findall(code_only))
            _, ext_deps = _extract_imports(content, lang)
            bucket["external_deps"].update(ext_deps)
            for trap in scan_file_traps(content, lang, rel):
                tid = trap["id"]
                if tid not in bucket["traps"]:
                    bucket["traps"][tid] = trap
                else:
                    bucket["traps"][tid]["count"] += trap["count"]

    units_out: list[dict[str, Any]] = []
    for uid, b in units_map.items():
        primary_lang = max(b["lang_votes"].items(), key=lambda kv: kv[1])[0]
        loc = max(1, b["loc"])
        compute_density = round(((b["loops"] * 3 + b["compute_primitives"] * 2) / loc) * 100.0, 2)
        traps = sorted(b["traps"].values(), key=lambda t: t["id"])
        trap_ids = {t["id"] for t in traps}
        spec = LANG_SPECS.get(primary_lang)
        host_block_set = HOST_ONLY_DEPS.get(primary_lang, set())
        blocked_deps = sorted(d for d in b["external_deps"] if d in host_block_set)

        unit_stem = Path(uid).name
        direct_tests = sum(1 for _, tc in test_contents if unit_stem in tc)

        reasons: list[str] = []
        if primary_lang == "rust":
            verdict, score, priority, strat = "keep-in-host", 100, 0, "already-rust"
            reasons.append("Already implemented in Rust.")
        elif primary_lang == "ui" or b["ui_files"] == len(b["files"]):
            verdict, score, priority, strat = "keep-in-host", 10, 0, "keep-in-host"
            reasons.append("UI/presentation layer belongs in the host framework.")
        elif "DYNAMIC-CODE" in trap_ids:
            verdict, score, priority, strat = "blocked", 15, 0, "refactor-before-port"
            reasons.append("Uses dynamic code execution or runtime evaluation (eval/exec/new Function/importlib).")
        elif "ALREADY-COMPILED" in trap_ids and compute_density < 5.0:
            verdict, score, priority, strat = "keep-in-host", 25, 10, "keep-in-host"
            reasons.append("Already executes compiled native kernels (Numba/Cython/PyTorch/JAX/NumPy C-ops); Rust speedup is usually negligible.")
        elif blocked_deps and compute_density < 4.0:
            verdict, score, priority, strat = "keep-in-host", 20, 5, "keep-in-host"
            reasons.append(f"Tightly coupled to host-only framework/runtime dependency ({', '.join(blocked_deps)}).")
        elif "ORM-CRUD-GLUE" in trap_ids and compute_density < 3.5:
            verdict, score, priority, strat = "keep-in-host", 30, 10, "keep-in-host"
            reasons.append("I/O-bound ORM/CRUD glue waits on the database rather than host CPU.")
        elif b["io_hits"] >= 3 and b["io_hits"] >= b["compute_primitives"] * 2:
            verdict, score, priority, strat = "keep-in-host", 35, 10, "keep-in-host"
            reasons.append("I/O and orchestration glue; wall time is dominated by syscalls and host glue.")
        else:
            has_stream = "FFI-CHATTER-STREAM" in trap_ids and b["loc"] >= 25 and b["loops"] >= 2
            has_compute = b["loc"] >= 25 and b["loops"] >= 2 and b["compute_primitives"] >= 2 and compute_density >= 3.0
            has_batch = b["loc"] >= 30 and b["loops"] >= 1 and b["compute_primitives"] >= 2 and compute_density >= 2.0
            if not (has_stream or has_compute or has_batch):
                verdict, score, priority, strat = "keep-in-host", 40, 10, "keep-in-host"
                reasons.append(f"No measurable CPU-bound compute ({b['loc']} LOC, {b['loops']} loop(s), density {compute_density}).")
            else:
                score = 90
                for t in traps:
                    score -= {"critical": 30, "high": 10, "medium": 5}.get(t["severity"], 2)
                if direct_tests > 0:
                    score += 6
                score = max(15, min(98, score))
                priority = max(1, min(100, round(score * 0.45 + min(compute_density * 7, 35) + (12 if direct_tests else 0) + (10 if has_stream else 0))))
                if has_stream or (b["loc"] >= 120 and compute_density >= 10.0):
                    verdict = "port-hot-path"
                    strat = f"full-hot-path ({spec['wholeAppMode']})" if spec else "full-hot-path"
                    reasons.append("Contains per-token/per-item streaming loops where fine-grained FFI crossings degrade throughput.")
                else:
                    verdict = "port-batch-ffi"
                    strat = f"coarse-batch-ffi ({spec['bridge']})" if spec else "coarse-batch-ffi"
                    reasons.append(f"Bounded compute module ({b['loc']} LOC, density {compute_density}) suitable for coarse-grained FFI.")

        units_out.append({
            "id": uid,
            "language": primary_lang,
            "files": b["files"],
            "loc": b["loc"],
            "loops": b["loops"],
            "computePrimitives": b["compute_primitives"],
            "computeDensity": compute_density,
            "directTests": direct_tests,
            "wave": 1,
            "verdict": verdict,
            "portabilityScore": score,
            "priority": priority,
            "boundaryStrategy": strat,
            "reasons": reasons,
            "traps": traps,
            "externalDeps": sorted(b["external_deps"]),
        })

    order = {"port-hot-path": 0, "port-batch-ffi": 1, "keep-in-host": 2, "blocked": 3}
    units_out.sort(key=lambda u: (order.get(u["verdict"], 9), -u["priority"], u["id"]))

    port_hot = sum(1 for u in units_out if u["verdict"] == "port-hot-path")
    port_batch = sum(1 for u in units_out if u["verdict"] == "port-batch-ffi")
    keep_host = sum(1 for u in units_out if u["verdict"] == "keep-in-host")
    blocked = sum(1 for u in units_out if u["verdict"] == "blocked")
    portable = port_hot + port_batch

    if source_files == 0:
        rec = "do-not-convert"
    elif lang_counts and set(lang_counts.keys()) == {"rust"}:
        rec = "already-rust"
    elif portable == 0:
        rec = "do-not-convert"
    elif keep_host > 0 or blocked > 0:
        rec = "selective-migration"
    else:
        rec = "full-migration-candidate"

    return {
        "tool": "rust-convert",
        "version": VERSION,
        "target": str(root),
        "elapsedMs": round((time.monotonic() - started) * 1000, 1),
        "recommendation": rec,
        "languages": lang_counts,
        "summary": {
            "sourceFiles": source_files,
            "testFiles": test_files,
            "uiFiles": ui_files,
            "totalLoc": total_loc,
            "units": len(units_out),
            "portHotPath": port_hot,
            "portBatchFfi": port_batch,
            "keepInHost": keep_host,
            "blocked": blocked,
        },
        "startHere": [u["id"] for u in units_out if u["verdict"] in ("port-hot-path", "port-batch-ffi")][:3],
        "units": units_out,
    }


def build_migration_plan(root_dir: str | Path) -> dict[str, Any]:
    report = assess_repository(root_dir)
    portable = [u for u in report["units"] if u["verdict"] in ("port-hot-path", "port-batch-ffi")]
    keep_units = [u for u in report["units"] if u["verdict"] == "keep-in-host"]
    blocked_units = [u for u in report["units"] if u["verdict"] == "blocked"]

    seen_deps: set[str] = set()
    crate_matrix: list[dict[str, str]] = []
    for u in report["units"]:
        for d in u["externalDeps"]:
            if d in DEP_CRATE_MAP and d not in seen_deps:
                seen_deps.add(d)
                crate_matrix.append({"dependency": d, **DEP_CRATE_MAP[d]})

    if report["summary"]["portHotPath"] > 0:
        strat_mode = "strangler-hot-path"
        strat_desc = "Migrate the cohesive hot path behind a Rust front-door or coarse boundary rather than bridging individual inner-loop functions across FFI."
    elif report["summary"]["portBatchFfi"] > 0:
        strat_mode = "coarse-batch-ffi"
        strat_desc = "Bridge bounded compute kernels across a coarse FFI boundary and benchmark including marshalling overhead."
    else:
        strat_mode = "keep-in-host"
        strat_desc = "Keep the repository in the host language; no module met the CPU compute threshold."

    return {
        "tool": "rust-convert",
        "version": VERSION,
        "target": report["target"],
        "recommendation": report["recommendation"],
        "strategy": {"mode": strat_mode, "description": strat_desc},
        "summary": report["summary"],
        "waves": [{"wave": 1, "units": portable}] if portable else [],
        "keepInHost": keep_units,
        "blocked": blocked_units,
        "crateMatrix": crate_matrix,
    }


def format_assess_terminal(report: dict[str, Any]) -> str:
    s = report["summary"]
    langs = ", ".join(f"{k}({v})" for k, v in sorted(report["languages"].items())) or "none"
    lines = [
        f"rust-convert assess v{report['version']}",
        f"Recommendation: {report['recommendation']}",
        f"Languages: {langs}",
        f"Units: {s['units']} total | port-hot-path: {s['portHotPath']} | port-batch-ffi: {s['portBatchFfi']} | keep-in-host: {s['keepInHost']} | blocked: {s['blocked']}",
        f"Files: {s['sourceFiles']} source, {s['testFiles']} test, {s['uiFiles']} UI | {s['totalLoc']} LOC",
    ]
    if report["startHere"]:
        lines.append(f"Start here: {', '.join(report['startHere'])}")
    lines.append("")
    lines.append("Unit Verdicts:")
    for u in report["units"]:
        tag = u["verdict"].upper()
        lines.append(f"  [{tag}] wave={u['wave']} {u['id']} ({u['language']}, {u['loc']} LOC, density={u['computeDensity']}, score={u['portabilityScore']}/100, tests={u['directTests']})")
        if u["verdict"] in ("port-hot-path", "port-batch-ffi"):
            lines.append(f"    Strategy: {u['boundaryStrategy']}")
            if u["traps"]:
                tr = ", ".join(f"{t['id']}({t['count']})" for t in u["traps"])
                lines.append(f"    Traps:    {tr}")
        elif u["reasons"]:
            lines.append(f"    Why:      {u['reasons'][0]}")
    return "\n".join(lines) + "\n"


def format_plan_markdown(plan: dict[str, Any]) -> str:
    s = plan["summary"]
    lines = [
        "# Rust Migration Plan",
        "",
        f"- **Target:** `{plan['target']}`",
        f"- **Overall Verdict:** `{plan['recommendation']}`",
        f"- **Strategy:** `{plan['strategy']['mode']}` - {plan['strategy']['description']}",
        f"- **Units:** {s['units']} total (`{s['portHotPath']}` port-hot-path, `{s['portBatchFfi']}` port-batch-ffi, `{s['keepInHost']}` keep-in-host, `{s['blocked']}` blocked)",
        "",
        "## Pre-Migration Gates (Mandatory)",
        "",
        "- [ ] Confirm Keep-vs-Port scope before writing Rust.",
        "- [ ] Run `rust-convert guard lock .` BEFORE modifying tests or porting code.",
        "- [ ] Run `rust-convert oracle --redact` against golden/production fixtures before cutover.",
        "- [ ] Keep original host path behind `RUST_CONVERT_MODE=original` kill switch.",
    ]
    if plan["waves"]:
        lines.extend(["", "## Migration Waves", ""])
        for w in plan["waves"]:
            lines.append(f"### Wave {w['wave']}")
            for u in w["units"]:
                lines.append(f"- `{u['id']}` (`{u['verdict']}`, `{u['boundaryStrategy']}`, score {u['portabilityScore']}/100)")
    if plan["keepInHost"]:
        lines.extend(["", "## Keep-in-Host Ledger", ""])
        for u in plan["keepInHost"]:
            why = u["reasons"][0] if u["reasons"] else "Low Rust ROI."
            lines.append(f"- `{u['id']}`: {why}")
    if plan["blocked"]:
        lines.extend(["", "## Blocked Units", ""])
        for u in plan["blocked"]:
            why = u["reasons"][0] if u["reasons"] else "Blocked."
            lines.append(f"- `{u['id']}`: {why}")
    return "\n".join(lines) + "\n"
