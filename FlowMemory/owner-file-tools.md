# Owner-private file MCP

- Confirmed design: Owner-only MCP file tools accept `owner://` references scoped to the current Owner's private document directory.
- Reads support line-range selection through `startLine` and `lineCount`. Literal search returns Owner-relative references, line numbers, and matching excerpts. Writes create or replace one file's full content.
- These tools do not execute shell commands. The current App Server approval contract only returns a decision and does not provide a confirmed Coordinator command-rewrite hook. Keep executable scripts in a location usable by the existing runtime unless that boundary changes.
- Owner-private storage is a convention for Owner documents, not a replacement or restriction of the Owner's existing worktree permissions.
