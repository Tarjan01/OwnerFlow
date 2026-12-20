Read one Artifact with `artifact_read({reference})`.
Use the full semantic reference returned by `artifact_list` or the worker, such as `Alice/test-fix`.
The call reads the Markdown on demand. If the targeted worker is closed, call `artifact_list({ archived: true })` and use the returned `archiveReference` with `artifact_read`.