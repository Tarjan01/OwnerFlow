# OwnerFlow

OwnerFlow 是一个为在软件开发中运行的长期存在的 Codex Agents 开发的系统。

OwnerFlow is a system developed for Codex Agents that run continuously during software development.

在软件的迭代开发中，用户需要反复思考产品决策，区分任务优先级，做大量系统工程任务，单Agent的上下文限制往往限制了模型的智力。为此，本项目通过Agent集群+定制多种系统工具的方式，解放模型的上下文，让主模型专注于与用户对齐产品需求。

In iterative software development, users need to repeatedly consider product decisions, prioritize tasks, and perform a large number of systems engineering tasks. However, the contextual limitations of a single agent often constrain the model’s intelligence. To address this, this project employs a cluster of agents combined with a variety of customized system tools to free the model from contextual constraints, allowing the main model to focus on aligning product requirements with the user’s needs.

该项目的主要功能与MCP均基于产品开发流程与节约主模型上下文的两条思路实现。 The main functions of this project, like those of MCP, are implemented based on two approaches: the product development process and the conservation of the main model context.

## Run

`pnpm install`
Use `pnpm dev:web` to build and start the frontend in port 5173.
Use `pnpm dev:coordinator` to start the coordinator (cooperate with Codex App Server) in port 8787.

## Current limits

- 带submodule的项目，创建worktree后，使用项目内自带的合并方式可能无法合并submodule。 In projects with submodules, after creating a worktree, you may not be able to merge the submodule using the project's built-in merge method.
- 同一项目的多Agent互相通知/群聊的功能暂未实现。 The feature allowing multiple agents within the same project to notify each other or engage in group chats has not yet been implemented.
- 暂未实现上下文组装等功能，大量接口依赖Codex App Server，所以目前也无法移除Codex内部自动添加的提示词。 Features such as context assembly have not yet been implemented, and many APIs rely on the Codex App Server; therefore, it is currently not possible to remove the prompts automatically added by Codex.
- 前端很朴素，暂无优化打算。 The front end is very simple. No plans to optimize it yet.

## Workspace

本项目均由AI自迭代开发。 All aspects of this project were developed through AI-driven iterative development.

- `apps/web/`: React/Vite browser shell with Demo fixture tabs and the current Live single-Owner flow.
- `apps/coordinator/`: Node/TypeScript Coordinator for Git inspection/import, persistence, HTTP/SSE, and one shared `codex app-server --stdio` child.
- `packages/shared/`: shared domain, API, and event contract compiled by both apps.
- `docs/design/product-direction.md`: accepted product decisions and delivery order for context transparency, Project Memory, Workers, Git integration, and the later workflow state machine.
- `docs/design/source-structure.md`: source folders and their responsibilities.