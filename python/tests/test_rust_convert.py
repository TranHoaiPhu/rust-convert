from __future__ import annotations

import io
import json
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "python" / "src"))

from rust_convert import (  # noqa: E402
    __version__,
    add_memory_rule,
    assess_repository,
    build_migration_plan,
    classify_byte_diff,
    list_memory_rules,
    lock_guard,
    remove_memory_rule,
    run_cli_oracle,
    verify_guard,
)
from rust_convert.mcp_server import handle_mcp_request, serve_streams  # noqa: E402


class RustConvertPythonParityTests(unittest.TestCase):
    def test_assess_matches_polyglot_example_verdicts(self) -> None:
        example = ROOT / "examples" / "polyglot-service"
        report = assess_repository(example)
        self.assertEqual(report["recommendation"], "selective-migration")
        self.assertEqual(report["summary"]["portHotPath"], 1)
        self.assertEqual(report["summary"]["portBatchFfi"], 2)
        self.assertEqual(report["summary"]["keepInHost"], 2)
        self.assertEqual(report["summary"]["blocked"], 1)

        by_id = {u["id"]: u["verdict"] for u in report["units"]}
        self.assertEqual(by_id["src/stream_router"], "port-hot-path")
        self.assertEqual(by_id["src/batch_packer"], "port-batch-ffi")
        self.assertEqual(by_id["src/text_codec"], "port-batch-ffi")
        self.assertEqual(by_id["src/embeddings"], "keep-in-host")
        self.assertEqual(by_id["src/db"], "keep-in-host")
        self.assertEqual(by_id["src/plugins"], "blocked")

        plan = build_migration_plan(example)
        self.assertEqual(plan["strategy"]["mode"], "strangler-hot-path")

    def test_guard_catches_weakening_and_fixture_tampering(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            d = Path(td)
            (d / "tests").mkdir()
            (d / "fixtures").mkdir()
            tf = d / "tests" / "test_codec.py"
            fx = d / "fixtures" / "sample.golden"
            tf.write_text("def test_exact():\n    assert 1 + 1 == 2\n", encoding="utf-8")
            fx.write_bytes(b"line1\r\nline2\r\n")

            locked = lock_guard(d)
            self.assertEqual(locked["strictAssertions"], 1)
            self.assertEqual(locked["fixtureCount"], 1)

            # CRLF -> LF normalization passes
            fx.write_bytes(b"line1\nline2\n")
            res_ok = verify_guard(d)
            self.assertEqual(res_ok["ok"], True)

            # Weakening & fixture modification both fail
            tf.write_text("def test_exact():\n    # assert 1 + 1 == 2\n    assert True\n", encoding="utf-8")
            fx.write_bytes(b"changed\n")
            res_fail = verify_guard(d, allow_test_edits=True)
            self.assertEqual(res_fail["ok"], False)
            codes = {v["code"] for v in res_fail["violations"]}
            self.assertIn("WEAK_ASSERTION", codes)
            self.assertIn("STRICT_ASSERTIONS_DROPPED", codes)
            self.assertIn("FIXTURE_MODIFIED", codes)

    def test_oracle_preserves_int64_and_numeric_lexemes(self) -> None:
        d_int64 = classify_byte_diff(
            b'{"id":9007199254740993}',
            b'{"id":9007199254740992}',
            ignore_json_whitespace=True,
        )
        self.assertEqual(d_int64["match"], False)
        self.assertEqual(d_int64["diffClass"], "JSON_VALUE_MISMATCH")

        d_float = classify_byte_diff(b'{"v":1.0}', b'{"v":1}', ignore_json_whitespace=True)
        self.assertEqual(d_float["match"], False)
        self.assertEqual(d_float["diffClass"], "JSON_NUMERIC_FORMAT_MISMATCH")

        d_ws = classify_byte_diff(b'{"a":1}', b'{ "a" : 1 }', ignore_json_whitespace=True)
        self.assertEqual(d_ws["match"], True)

        d_ascii = classify_byte_diff(
            b'{"s":"\\ud83d\\udd25"}',
            '{"s":"\U0001f525"}'.encode("utf-8"),
        )
        self.assertEqual(d_ascii["match"], False)
        self.assertEqual(d_ascii["diffClass"], "JSON_ASCII_ESCAPE_MISMATCH")

    def test_cli_oracle_and_memory_and_mcp(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            d = Path(td)
            py = f'"{sys.executable}"'
            rep = run_cli_oracle(
                baseline_cmd=f'{py} -c "import sys; sys.stdout.write(chr(123)+chr(34)+chr(111)+chr(107)+chr(34)+chr(58)+chr(116)+chr(114)+chr(117)+chr(101)+chr(125))"',
                candidate_cmd=f'{py} -c "import sys; sys.stdout.write(chr(123)+chr(34)+chr(111)+chr(107)+chr(34)+chr(58)+chr(116)+chr(114)+chr(117)+chr(101)+chr(125))"',
                cases=[{"id": "c1", "input": "hello"}],
                redact=True,
            )
            self.assertEqual(rep["ok"], True)
            self.assertEqual(rep["redacted"], True)

            added = add_memory_rule(d, rule="Use f64::round_ties_even", category="numeric-parity")
            self.assertEqual(added["entry"]["id"], "MEM-001")
            self.assertEqual(len(list_memory_rules(d)), 1)
            rem = remove_memory_rule(d, "MEM-001")
            self.assertEqual(rem["removed"], True)

            init_res = handle_mcp_request({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-11-25"}})
            self.assertIsNotNone(init_res)
            self.assertEqual(init_res["result"]["serverInfo"]["version"], __version__)
            tools_res = handle_mcp_request({"jsonrpc": "2.0", "id": 2, "method": "tools/list"})
            self.assertEqual(len(tools_res["result"]["tools"]), 5)

            # Verify Content-Length and NDJSON framing on serve_streams
            ping = json.dumps({"jsonrpc": "2.0", "id": 7, "method": "ping"}).encode("utf-8")
            framed_in = io.BytesIO(f"Content-Length: {len(ping)}\r\n\r\n".encode("ascii") + ping)
            framed_out = io.BytesIO()
            self.assertEqual(serve_streams(framed_in, framed_out), 0)
            raw_out = framed_out.getvalue()
            self.assertTrue(raw_out.startswith(b"Content-Length: "))
            self.assertIn(b'"id": 7', raw_out)

    def test_guard_accepts_node_object_fixture_lock_and_catches_deletions(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            d = Path(td)
            (d / "tests").mkdir()
            (d / "fixtures").mkdir()
            tf = d / "tests" / "test_math.py"
            fx = d / "fixtures" / "case.golden"
            tf.write_text("def test_add():\n    assert 2 + 2 == 4\n", encoding="utf-8")
            fx.write_bytes(b"ok\n")

            lock_guard(d)
            lp = d / ".rust-convert" / "guard-lock.json"
            data = json.loads(lp.read_text("utf-8"))
            # Rewrite fixture entry into Node.js object schema { sha256, bytes, binary }
            h = data["fixtures"]["fixtures/case.golden"]
            data["fixtures"]["fixtures/case.golden"] = {"sha256": h, "bytes": 3, "binary": False}
            lp.write_text(json.dumps(data, indent=2), encoding="utf-8")

            self.assertEqual(verify_guard(d)["ok"], True)

            # Mutating fixture fails
            fx.write_bytes(b"tampered\n")
            res_mod = verify_guard(d)
            self.assertEqual(res_mod["ok"], False)
            self.assertIn("FIXTURE_MODIFIED", {v["code"] for v in res_mod["violations"]})

            # Deleting test & fixture fails even with allow_fixture_update=True
            tf.unlink()
            fx.unlink()
            res_del = verify_guard(d, allow_test_edits=True, allow_fixture_update=True)
            self.assertEqual(res_del["ok"], False)
            codes = {v["code"] for v in res_del["violations"]}
            self.assertIn("TEST_FILE_DELETED", codes)
            self.assertIn("FIXTURE_DELETED", codes)


if __name__ == "__main__":
    unittest.main()
