Manage your Owner To-do items with `mode` set to `create`, `update`, `list`, `read`, or `delete`.
An item can have one of the following statuses: pending/in_progress/completed.

All modes:
`create` takes a concise title (no more than 20 English words or 30 Chinese words) and you may set `status`, `workers` and `docs`. Omit `status` to set `pengding`.
`update` uses `id`, changes only specified fields, and replaces `workers` and `docs` lists (`[]` clears them)
`list` hides completed items unless `includeCompleted` is true. When there are queued messages, the result also indicates number of messages to read.
`read` returns one item by `id`, including Workers and document references.
`delete` uses `id` and leaves linked documents intact. 