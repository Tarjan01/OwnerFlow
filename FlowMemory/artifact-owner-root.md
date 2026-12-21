# Artifact Owner-root storage

- Artifact files are stored under each Owner private root at `artifacts/{staging,submitted,archive}`.
- Deleting an Owner removes the entire Owner root and removes that Owner's persisted archive metadata.
- Existing files with metadata from both legacy app-data and project-local roots migrate to the matching Owner root. Legacy files without an Owner mapping are deleted.
- Artifact storage mode settings, fields, and API are removed.
- Owner Artifact reads use `document` read mode with `artifact://<existing artifact reference>`. `artifact_read` is removed while `artifact_list` and `artifact_submit` remain.
- `document` read recognizes `owner://`, `memory://`, and `artifact://`. For `document` and `document_create`, `memory://` denotes the repository's `FlowMemory/` directory. For example, `memory://design/notes.md` resolves to `FlowMemory/design/notes.md`. Use `AGENTS.md` directly for read-only access. Workers may only read or grep Project Memory.
