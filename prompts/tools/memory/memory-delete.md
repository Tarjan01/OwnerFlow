Delete one obsolete or incorrect Project Memory note under source-repository
`FlowMemory/` after explicit user approval. Pass its repository-relative `path`
and exact previously read `expectedMarkdown`. The Coordinator rechecks it;
changes return a conflict and leave the file.
