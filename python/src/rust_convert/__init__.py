"""Zero-dependency polyglot Rust migration triage, guard, oracle, and MCP server."""

from .assess import assess_repository, build_migration_plan, format_assess_terminal, format_plan_markdown
from .guard import lock_guard, verify_guard, format_guard_terminal
from .memory import add_memory_rule, list_memory_rules, remove_memory_rule
from .oracle import classify_byte_diff, load_cases_jsonl, run_cli_oracle, run_http_oracle, format_oracle_terminal

__version__ = "1.1.0"

__all__ = [
    "__version__",
    "assess_repository",
    "build_migration_plan",
    "format_assess_terminal",
    "format_plan_markdown",
    "lock_guard",
    "verify_guard",
    "format_guard_terminal",
    "classify_byte_diff",
    "load_cases_jsonl",
    "run_cli_oracle",
    "run_http_oracle",
    "format_oracle_terminal",
    "add_memory_rule",
    "list_memory_rules",
    "remove_memory_rule",
]
