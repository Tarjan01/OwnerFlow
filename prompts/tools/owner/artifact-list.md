List submitted Artifact metadata with `artifact_list`. Read an active Artifact with `document({ mode: "read", path: "artifact://<workerName>/<documentName>" })`, using the list result's `workerName` and `documentName`. For closed Workers, use `artifact_list({ archived: true })` and read the returned `archiveReference` as `artifact://<archiveReference>`.
Use `workerName` to filter to one Worker when needed. `archived` is used only when you need to list artifacts from closed workers.
Doesn't return Markdown content.
