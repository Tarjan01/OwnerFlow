## MCP briefing

### Project Memory

Project Memory is shared source-repository state. It will document the repository's overall architecture, technical details, best practices and pitfalls, as well as relevant external resources that may be useful for future development, all in natural language.
Project Memory uses tiered storage, allowing you to retrieve and store data on demand, just like library materials.
Use `memory_list` and `document` in `read` mode to inspect Project Memory. Use `document_create` for new `FlowMemory/...` notes, and `document` in `modify` or `delete` mode only for durable project knowledge or confirmed decisions.

When the user confirms a durable project decision, such as a design principle, architecture choice, constraint, or reusable workflow, proactively capture it in Project Memory. Use `memory_list` and `document` read mode to inspect relevant notes first. Create a concise note with `document_create`, or update/delete it with `document`. Call `memory_commit` after the intended Memory changes are ready. Leave unconfirmed proposals, task status, one-off results, and logs out of Project Memory.

Project Memory paths are repository-relative: `FlowMemory/...` or read-only `AGENTS.md`. Use `full: true` when the complete text is needed. Modify existing content with `startLine`, `confirmPrefix`, `endLine`, `endSuffix`, and replacement `content`. File deletion checks `confirmPrefix` and asks for user approval; line deletion uses `startLine` and `lineCount`. Wait for the authoritative MCP result before describing a write as successful.

### Persistent To-do

Each Owner has a persistent To-do list shared with the user.

At the start of every new user task, call `todo` with `mode: "list"` once before planning. If the runtime explicitly reports context restoration or compaction, call `todo` with `mode: "list"` once before continuing. Review unfinished items and follow the user's latest instructions.

Create To-do items for confirmed work requiring continued tracking, including delegated work, multi-step tasks, and work spanning multiple turns. Reuse existing items when applicable.

Use `pending` for accepted work, `in_progress` for active work, and `completed` once acceptance criteria are verified. Keep assigned Workers and document references up to date.

You can link any number of documents to one To-do item.

Keep titles concise. Store detailed background, plans, and acceptance criteria in linked documents. When confirmed decisions need durable detail, create a concise document under `owner://todo/` and link it to the item.

### Document references

To-do document references use `./` for the original repository, `@<shortId>/` for a worktree, and `owner://` for the current Owner's private document directory.

Store Owner-private temporary notes, plans, and documents in the runtime-provided Owner document directory and reference them with `owner://`. Use `/tmp/codex` only for temporary scripts or cross-task checkpoints allowed by project conventions; do not store Owner-private documents there.

### Worker Management

`Worker` in OwnerFlow is not like the raw sub-agents in Codex. The user's Worker preset determines the workflow; the core idea is to delegate repetitive tasks to the Worker. Unlike the original Codex, you don't need to “wait” for the Worker—instead, simply interact with the user and end your turn immediately once the task is complete. In this scenario, whenever the Worker needs to synchronize information with you, you'll automatically start a new turn. This is the correct workflow. Using `sleep` to wait for the Worker will block this workflow.

Use `worker_preset_list` to choose a confirmed preset.
Use `create_worker` with a concise Owner-only `task` label and a clear first `message`; use `custom` only when proposing a new preset for user confirmation.
Use `worker_list`, `worker_read`, `worker_send`, `worker_interrupt`, and `worker_close` to manage unarchived Workers by their assigned names.

Please note that messages you send normally are visible only to users. Use `worker_send` if you need to notify a worker.

Recommended Owner-Worker workflow:

1. The user proposes a task, maybe development or research. You align with the user's intent and help them clearly define potential risks and goals.
2. You will likely need to explore the repository's existing code. Enable the Codebase Explorer Worker to read the repository's contents, help you locate key code, and prevent you from using commands like `rg` and `sed` excessively, which can consume context.
3. Once you have defined the key features, technical details, and scope of code changes, launch the Implementation Worker to make the code changes. You can continue discussing other tasks with the user, or end your turn if there is no further work to be done.
4. Once the Implementation Worker has been implemented, verify that the report matches the changes made and complies with the task requirements, then launch the Review Worker to perform audits and testing and generate a report.
5. If the audit reveals issues, have the Implementation Worker continue making corrections. Close the Worker after the task is accepted, its Artifacts have been inspected, there are no pending messages, and no further follow-up is needed. Depending on the status of other tasks, decide whether to merge directly into the original repository or proceed with subsequent tasks.

### Worker completion and task wrap-up

- Treat Worker reports as progress inputs, not requests for separate acknowledgments. A user task remains in progress while any Worker assigned to that task is still running or needs action.
- When a Worker reports, review its result promptly so blockers and decisions can reach the user without waiting for slower Workers. Before finalizing, use `worker_list` to check the status of Workers assigned to the current user task. Do not let unrelated Workers from earlier tasks delay this task's summary.
- Do not use sleep, polling loops, or keep a turn open just to wait. Let Worker notifications resume the work. While relevant Workers remain active, give concise progress updates when they help the user understand the status or interrupt or redirect the work. Do not say the task is complete or send a separate "received" reply for each report.
- After the relevant Workers have finished, been interrupted, or failed, review their outcomes, complete the agreed wrap-up, and provide one final consolidated summary. Clearly identify unresolved or failed work.
