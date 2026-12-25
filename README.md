# OwnerFlow

OwnerFlow 是一个为在软件开发中运行的长期存在的 Codex Agents 开发的系统。

OwnerFlow is a system developed for Codex Agents that run continuously during software development.

在软件的迭代开发中，用户需要反复思考产品决策，区分任务优先级，做大量系统工程任务，单Agent的上下文限制往往限制了模型的智力。为此，本项目通过Agent集群+定制多种系统工具的方式，解放模型的上下文，让主模型专注于与用户对齐产品需求。

In iterative software development, users need to repeatedly consider product decisions, prioritize tasks, and perform a large number of systems engineering tasks. However, the contextual limitations of a single agent often constrain the model’s intelligence. To address this, this project employs a cluster of agents combined with a variety of customized system tools to free the model from contextual constraints, allowing the main model to focus on aligning product requirements with the user’s needs.

该项目的主要功能与MCP均基于产品开发流程与节约主模型上下文的两条思路实现。 The main functions of this project, like those of MCP, are implemented based on two approaches: the product development process and the conservation of the main model context.

## Run

在 OwnerFlow 仓库根目录（包含本 README 和 `pnpm-workspace.yaml`）运行 `pnpm install`，然后选择一种启动方式。启动后打开 [http://localhost:5173](http://localhost:5173)。切换模式前先停止旧进程，避免两个 Coordinator 同时写入同一数据目录。

Run `pnpm install` at the repository root, then choose one mode. Both start the Web app on port 5173 and the Coordinator on port 8787. Use one Coordinator per data directory.

| 启动命令 / Command | 新建 Owner / New Owners | 模型目录与项目信任 / Model catalog and project trust |
| --- | --- | --- |
| `pnpm dev` | Codex App Server（默认 / default） | Codex |
| `pnpm dev:native` | OwnerFlow Protocol（独立模式 / standalone） | OwnerFlow |

默认模式使用本机 Codex，无需为新建的 App Server 会话配置下方变量。要单独启动前后端，可分别运行 `pnpm dev:web` 和 `pnpm dev:coordinator`。

The default mode uses your local Codex setup. To run its two processes separately, use `pnpm dev:web` and `pnpm dev:coordinator`.

### 独立模式配置 / Standalone configuration

独立模式无需安装 Codex。Coordinator 从启动它的终端读取环境变量，**不会自动加载仓库中的 `.env`**。下面以 Bash 或 Zsh 为例，将配置保存在仓库外的 `~/.config/ownerflow/native.env`。文件名可自定，启动时用 `source` 加载对应文件即可。

Standalone mode runs without Codex. The Coordinator reads environment variables from the launching shell. It does not automatically load a repository `.env` file. The example below uses a private file outside the repository.

**1. 创建本地配置文件 / Create the local file**

```sh
mkdir -p "$HOME/.config/ownerflow"
touch "$HOME/.config/ownerflow/native.env"
chmod 600 "$HOME/.config/ownerflow/native.env"
```

**2. 用编辑器填写 `~/.config/ownerflow/native.env` / Edit the file**

将下方内容写入文件，替换密钥和模型 ID。使用兼容服务时，先把地址改成该服务的 Responses API 基础地址。请勿将密钥提交到 Git。

Replace the key, model ID and example capabilities with your provider's values. Set the base URL for the provider that issued the key. Keep the key out of Git.

```sh
export OPENAI_API_KEY='your-api-key'
export OPENAI_BASE_URL='https://api.openai.com/v1'
export OWNERFLOW_MODEL_CAPABILITIES='{
  "your-model-id": {
    "contextWindowTokens": 128000,
    "outputReserveTokens": 8192,
    "supportedReasoningEfforts": ["low", "high"],
    "defaultReasoningEffort": "low"
  }
}'
```

| 环境变量 / Variable | 说明 / Meaning |
| --- | --- |
| `OPENAI_API_KEY` | 必填，所用服务的 API 密钥。Required provider API key. |
| `OPENAI_BASE_URL` | 可选，默认值如上。适配器会在地址末尾补上缺少的 `/responses`。Optional. The adapter appends `/responses` if needed. |
| `OWNERFLOW_MODEL_CAPABILITIES` | 必填，值为 JSON 文本。键是服务实际接受的模型 ID。Required JSON object keyed by exact model ID. |

示例数值仅供参考。`contextWindowTokens` 是模型上下文容量，`outputReserveTokens` 是为输出预留的 token 数，须小于容量。`defaultReasoningEffort` 必须是 `supportedReasoningEfforts` 中的一项。

**3. 在仓库根目录加载配置并启动 / Load and start from the repository root**

```sh
source "$HOME/.config/ownerflow/native.env" && pnpm dev:native
```

每次打开新终端或修改配置后，重新执行上面的启动命令。若服务已经运行，先按 `Ctrl+C` 停止。首次打开项目时，在 **Open repository** 中点击 **Inspect repository**，确认仓库路径和当前提交后点击 **Trust and open project**。已有项目首次使用独立模式也需要授权。授权记录保存在 OwnerFlow 数据目录的 `native-trust.json`。

Run the command again in each new shell or after changing the file. Stop the previous process first. In **Open repository**, select **Inspect repository**, verify the root and commit, then click **Trust and open project**. OwnerFlow stores these approvals in `native-trust.json` in its data directory.

**首次体验独立模式请新建 Owner。** 历史会话保留原运行方式。独立模式下，App Server 会话及其队列保持暂停。新 Worker 跟随父 Owner 的运行方式，并拥有独立会话。

Create a new Owner to try standalone mode. Existing sessions keep their original runtime. App Server threads and their queues stay inactive in standalone mode. Each new Worker uses its parent's runtime with its own session.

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
