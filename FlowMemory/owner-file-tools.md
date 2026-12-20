# Owner-private file MCP

- Confirmed Owner-only file tools accept `owner://` references scoped to the current Owner's private document directory. Owner identity and directory come from the authenticated MCP binding.
- Reads support 1-based line-range selection through `startLine` and `lineCount`. Case-sensitive literal search scans UTF-8 regular files recursively and returns Owner-relative references, line numbers, and full matching lines. Writes create or fully replace a file and create missing parent directories.
- `owner_file_replace_line` replaces one existing 1-based line only when it matches `expectedLine`; it preserves the line terminator and rejects multiline replacements. The Coordinator-owned `todo.json` is excluded from Owner file tools.
- Project Memory uses a separate `memory_replace_line` operation with the same expected-line rule, while retaining its existing repository path validation, Git guard, and status refresh.
- These tools do not execute shell commands. The current App Server approval contract only returns a decision and does not provide a confirmed Coordinator command-rewrite hook. Keep executable scripts in a location usable by the existing runtime unless that boundary changes.
- Owner-private storage is a convention for Owner documents, not a replacement or restriction of the Owner's existing worktree permissions.
