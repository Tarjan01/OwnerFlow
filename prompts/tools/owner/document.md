Use `document` with `mode` to read, modify, delete, search Owner documents, or run native grep, sed, or a sed/grep pipeline. Use `owner://...` for private Owner documents, `memory://...` for Project Memory, `AGENTS.md` for its existing read-only path, and `artifact://<workerName>/<documentName>` or `artifact://<archiveReference>` to read an Artifact listed by `artifact_list`.
Before making changes, use `lineNumbers: true` parameter to read the content. This will display line numbers at the beginning of each line, making it easier for you to locate the areas you need to edit.

- `read`: returns the first 100 lines by default. Use `full: true` for the complete file, or provide both 1-based `startLine` and `lineCount` (1–100).
- `modify`: changes an existing file only. Provide `startLine`, `confirmPrefix`, `endLine`, `endSuffix`, and replacement `content`. On `startLine`, find the first `confirmPrefix`; on `endLine`, find the first `endSuffix` after that start. Replace the inclusive range from the first marker through the last marker. Both markers must be non-empty.
- `delete`: provide `confirmPrefix` to delete a file; it must match at least the first 10 characters and may be longer. File deletion asks for user confirmation. To delete lines, provide `startLine` and `lineCount`; a range past EOF is truncated and the result reports the actual deleted count.
- `search`: recursively finds case-sensitive literal matches in Owner documents and returns matching lines.
- `grep`: runs native grep on one `path` using `pattern` and returns raw stdout.
- `sed`: runs native sed on one `path` using `script`; optional `inPlace` defaults to false. Returns raw stdout.
- `pipeline`: provide ordered `stages`, each using only `tool: "sed"` with `script` or `tool: "grep"` with `pattern`. Returns the final raw stdout and does not modify the file.
