Read one Artifact with `artifact_read({reference})`. Use the full semantic
reference returned by `artifact_list` or `artifact_submit`, such as
`Alice/test-fix`. The call reads the Markdown on demand and does not require a
previous list call. If an active reference no longer resolves after Worker
close, call `artifact_list({ archived: true })` and use the returned
`archiveReference` with `artifact_read`.
