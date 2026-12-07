#!/usr/bin/env python3
"""PreToolUse guard for subagents: block Edit/Write outside the agent's allowed folders.

Usage in an agent's frontmatter:
    command: python3 -I "$CLAUDE_PROJECT_DIR/.claude/hooks/guard_paths.py" backend/ scripts/

Reads the hook JSON from stdin, resolves the target file relative to its git root
(works inside worktrees, whose .git is a file), and exits 2 to block when the path
is not under any allowed prefix. Exit code 2 sends stderr back to the agent.
Note: this guards file-editing tools only, not Bash.
"""

import json
import sys
from pathlib import Path


def repo_relative(path: Path) -> str | None:
    for parent in path.parents:
        if (parent / ".git").exists():
            return path.relative_to(parent).as_posix()
    return None


def main() -> int:
    allowed = [prefix.rstrip("/") + "/" for prefix in sys.argv[1:]]
    event = json.load(sys.stdin)
    tool_input = event.get("tool_input", {})
    raw = tool_input.get("file_path") or tool_input.get("notebook_path")
    if not raw:
        return 0

    target = Path(raw)
    if not target.is_absolute():
        target = Path(event.get("cwd", ".")) / target
    rel = repo_relative(target.resolve())

    if rel is not None and any(rel.startswith(prefix) for prefix in allowed):
        return 0

    print(
        f"Blocked: {raw} is outside your zone ({', '.join(allowed)}). "
        "If this change is needed, describe it in your report for the tech lead instead.",
        file=sys.stderr,
    )
    return 2


if __name__ == "__main__":
    sys.exit(main())
