Read one Project Memory document from the current repository. Pass `path` as a repository-relative Markdown path with `/` separators.

By default, reads return the first 100 lines. Documents with 100 lines or fewer are returned in full. For progressive reading, make the default read first, then pass its `nextStartLine` with `lineCount` (1–100) to read the next section. `startLine` is 1-based, and both range arguments are required together. Use `full: true` to read the exact complete content; do not combine it with range arguments.

Successful reads report `startLine`, returned `lineCount`, `totalLines`, UTF-8 `totalBytes`, and `truncated`. When more lines remain, `nextStartLine` gives the next range start. Continue with that value and a `lineCount` of at most 100.
