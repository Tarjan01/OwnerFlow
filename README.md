# OwnerFlow

OwnerFlow 是一个为在软件开发中运行的长期存在的 Codex Agents 开发的系统。

OwnerFlow is a system developed for Codex Agents that run continuously during software development.

在软件的迭代开发中，用户需要反复思考产品决策，区分任务优先级，做大量系统工程任务，单Agent的上下文限制往往限制了模型的智力。为此，本项目通过Agent集群+定制多种系统工具的方式，解放模型的上下文，让主模型专注于与用户对齐产品需求。

In iterative software development, users need to repeatedly consider product decisions, prioritize tasks, and perform a large number of systems engineering tasks. However, the contextual limitations of a single agent often constrain the model’s intelligence. To address this, this project employs a cluster of agents combined with a variety of customized system tools to free the model from contextual constraints, allowing the main model to focus on aligning product requirements with the user’s needs.

该项目的主要功能与MCP均基于产品开发流程与节约主模型上下文的两条思路实现。 The main functions of this project, like those of MCP, are implemented based on two approaches: the product development process and the conservation of the main model context.

## Run

Run `pnpm install`, then choose one startup command. Both start the Web app on port 5173 and the Coordinator on port 8787.

| Command | New Owners | Model catalog and project trust |
| --- | --- | --- |
| `pnpm dev` | Codex App Server | Codex |
| `pnpm dev:native` | OwnerFlow Protocol via the Responses API | OwnerFlow |

New Workers use their parent Owner's runtime and have their own sessions. Existing sessions keep their original runtime. Standalone mode leaves App Server threads and their queues inactive. Use one Coordinator per data directory.

### Standalone configuration

Set `OPENAI_API_KEY` in the Coordinator environment. For a compatible Responses endpoint, set `OPENAI_BASE_URL` as needed. Replace the example model ID, token limits and reasoning efforts with the values supported by your provider.

```sh
export OWNERFLOW_MODEL_CAPABILITIES='{"your-model-id":{"contextWindowTokens":128000,"outputReserveTokens":8192,"supportedReasoningEfforts":["low","high"],"defaultReasoningEffort":"low"}}'
pnpm dev:native
```

In **Open repository**, select **Inspect repository** to review the repository root and current commit. Click **Trust and open project** to authorize that root for standalone mode. OwnerFlow stores these authorizations in `native-trust.json` in its data directory. Previously imported repositories also need confirmation on first use in standalone mode.

For separate development processes, use `pnpm dev:web` and `pnpm dev:coordinator` (App Server).

### Sending a follow-up during a Protocol turn

| Action | When the Agent receives the message |
| --- | --- |
| Queue | After the current turn finishes, in a new turn. |
| Append next | With the next tool results in the current turn, if the queue order allows. If the turn ends first, the message waits in the normal queue. |
| Steer | In the current turn. OwnerFlow stops reading the current response and lets any running tool finish before sending the new instruction. |

**Append next** is available for text while a Protocol Owner or Worker can accept it. It leaves the current response running. A queued receipt confirms that OwnerFlow has saved the message for delivery.

## Current limits

- 带submodule的项目，创建worktree后，使用项目内自带的合并方式可能无法合并submodule。 In projects with submodules, after creating a worktree, you may not be able to merge the submodule using the project's built-in merge method.
- 同一项目的多Agent互相通知/群聊的功能暂未实现。 The feature allowing multiple agents within the same project to notify each other or engage in group chats has not yet been implemented.
- 独立模式由 OwnerFlow 组装会话上下文。临时会话仍需 Codex App Server。 OwnerFlow assembles conversation context in standalone mode. Temporary sessions still require Codex App Server.
- 前端很朴素，暂无优化打算。 The front end is very simple. No plans to optimize it yet.

## Workspace

本项目均由AI自迭代开发。 All aspects of this project were developed through AI-driven iterative development.

- `apps/web/`: React/Vite browser shell with Demo fixture tabs and the current Live single-Owner flow.
- `apps/coordinator/`: Node/TypeScript Coordinator for Git inspection/import, persistence, HTTP/SSE, and routing each Agent to its runtime.
- `packages/agent-protocol/`: Responses API adapter, session checkpoints and context compaction helpers.
- `packages/shared/`: shared domain, API, and event contract compiled by both apps.
- `docs/design/product-direction.md`: accepted product decisions and delivery order for context transparency, Project Memory, Workers, Git integration, and the later workflow state machine.
- `docs/design/source-structure.md`: source folders and their responsibilities.
