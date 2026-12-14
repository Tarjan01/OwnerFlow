Update an existing concise Project Memory note when durable architecture,
constraints, or confirmed project conclusions change. Do not use it for
one-off results, transient progress, raw logs, or task reports. Pass its
repository-relative `path`, the exact Markdown previously read as
`expectedMarkdown`, and replacement `markdown`; a changed file returns a
conflict without overwriting it. This does not create a Git commit; call
`memory_commit` when the intended Project Memory changes are ready.

When exact full text is needed, call `memory_read` with `full: true` before
passing it as `expectedMarkdown`.
