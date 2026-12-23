# Prompt Registry

`prompts/` is the source of model-facing text that OwnerFlow ships and loads.
Only the files listed below are runtime prompt sources. Keep implementation
and audit handoffs in the active Owner or Worker temporary-document directory
supplied in that thread's context, not in this directory.

## Runtime files

```text
prompts/
├── build/
│   ├── single-owner-owner-developer-instruction.md
│   ├── task-agent-template.md
│   └── temporary-session-developer-instruction.md
├── profiles/
│   └── owners/
│       ├── ai-owner.md
│       ├── backend-owner.md
│       ├── frontend-owner.md
│       └── investigate-owner.md
├── seeds/
│   └── workers/
│       ├── experiment-worker.md
│       ├── codebase-explorer-worker.md
│       ├── implementation-worker.md
│       ├── research-worker.md
│       └── review-worker.md
├── system/
│   ├── owner.md
│   └── worker-prompt.md
└── tools/
    ├── memory/       # memory_list and memory_commit
    ├── owner/        # document, document_create, and Owner-only tools
    └── worker/       # artifact_submit and worker_notify_owner
```

`system/owner.md` and `build/single-owner-owner-developer-instruction.md` are
combined for live Owner threads. `system/worker-prompt.md`,
`build/task-agent-template.md`, and the selected seed are combined for live
Workers. The Temporary Session template is combined with its selected preset.
Prompt text is rendered into a thread context snapshot. An existing thread
keeps that snapshot during its current context cycle. Owner context
compaction or rebuild can start a new cycle and render the current prompt
files or local overrides.

## MCP visibility

Owner threads receive `memory_list`, `memory_commit`, `document`,
`document_create`, `message_queue`, Worker management tools, and `artifact_list`.
Artifact content is read with `document` and an `artifact://` reference. Worker threads receive `memory_list`, `document`, `artifact_submit`, and
`worker_notify_owner`; `document` is limited to Project Memory `read` and
`grep` modes for Workers and uses the same tool name with a role-specific
description and schema. Temporary and unknown MCP kinds receive no OwnerFlow
tools. The Coordinator checks the authenticated thread binding before calls.

## Editing

System Settings exposes the same runtime catalog through `/api/prompts`, with
expected-text conflict checks. Repository files are shipped defaults; edits
made in System Settings are stored as local overrides in the OwnerFlow
application data directory's `prompt.json` and are loaded when a new prompt
snapshot is rendered.
Worker preset records are stored in the OwnerFlow application data directory;
`seeds/workers/` provides their reset sources.

Project Memory is separate from this prompt registry. It lives in the imported
source repository's `FlowMemory/` and is changed through the Owner's `document`
tool; `memory_commit` commits pending Memory changes.
