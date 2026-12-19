# Owner-private file MCP

- OwnerFlow provides Owner-only file read, write, and literal search tools for the current Owner's private document directory. These tools accept `owner://` references and resolve them against that Owner's directory.
- Reads support line-range selection through `startLine` and `lineCount`. Search returns Owner-relative references, line numbers, and matching excerpts. Writes create or replace one file's full content.
- The tools do not execute shell commands. App Server command execution remains outside the Coordinator path rewrite boundary, so executable scripts should stay in a location usable by the existing runtime until a supported execution hook exists.
- Owner-private storage is a convention for Owner documents, not a replacement or restriction of the Owner's existing worktree permissions.
