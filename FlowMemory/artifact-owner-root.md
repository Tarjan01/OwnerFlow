# Artifact Owner-root storage

- Artifact files are stored under each Owner private root at `artifacts/{staging,submitted,archive}`.
- Deleting an Owner removes the entire Owner root and removes that Owner's persisted archive metadata.
- Existing files with metadata from both legacy app-data and project-local roots migrate to the matching Owner root. Legacy files without an Owner mapping are deleted.
- Artifact storage mode settings, fields, and API are removed.
- Owner Artifact reads use `document` read mode with `artifact://<existing artifact reference>`. `artifact_read` is removed while `artifact_list` and `artifact_submit` remain.
- `document` read recognizes `owner://`, `memory://`, and `artifact://`. Worker document permissions remain limited to Project Memory read and grep.
