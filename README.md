# OwnerFlow

OwnerFlow 是一个为在软件开发中运行的长期存在的 Codex Agents 开发的系统。

OwnerFlow is a system developed for Codex Agents that run continuously during software development.

在软件的迭代开发中，用户需要反复思考产品决策，区分任务优先级，做大量系统工程任务，单Agent的上下文限制往往限制了模型的智力。为此，本项目通过Agent集群+定制多种系统工具的方式，解放模型的上下文，让主模型专注于与用户对齐产品需求。

In iterative software development, users need to repeatedly consider product decisions, prioritize tasks, and perform a large number of systems engineering tasks. However, the contextual limitations of a single agent often constrain the model’s intelligence. To address this, this project employs a cluster of agents combined with a variety of customized system tools to free the model from contextual constraints, allowing the main model to focus on aligning product requirements with the user’s needs.

该项目的主要功能与MCP均基于产品开发流程与节约主模型上下文的两条思路实现。 The main functions of this project, like those of MCP, are implemented based on two approaches: the product development process and the conservation of the main model context.

## Run

安装依赖后运行 `pnpm ownerflow` 在当前目录进行对话，输入 `/exit` 退出。运行 `pnpm ownerflow web` 同时启动 Coordinator 和 Web，按 Ctrl+C 一起退出。也可将仓库的 `ownerflow.mjs` 链接到 PATH 中的 `ownerflow`，在任意目录使用 `ownerflow` 或 `ownerflow web`。

首次启动自动创建两个 JSON 文件。可用 `OWNERFLOW_HOME` 更换配置目录。

- `~/.ownerflow/config` 保存模型和接口，例如 `{"model":"gpt-5","worker_model":"gpt-5-mini","base_url":"https://api.openai.com/v1"}`。省略 worker_model 时沿用主模型。
- `~/.ownerflow/auth.json` 保存 `{"OPENAI_API_KEY":"你的 API Key"}`，新文件权限为 0600。

统一入口默认使用 Native。终端直接运行单会话，Web 提供项目和 Worker 协作。两者都需要支持 Responses 流式工具调用的服务。仅在可信目录运行，根 AGENTS.md、对话和工具读取的内容会发送给配置的服务。历史明文保存在 OwnerFlowNative 数据目录。模型可请求创建文件或精确替换唯一匹配的文本。CLI 交互时输入 y 批准本次操作，管道输入默认拒绝。Web 沿用命令审批设置。只读 Worker 不提供编辑工具。macOS 通过 sandbox-exec 执行离线 shell，限制 30 秒和 16000 字符，其他系统关闭 shell。只在可信仓库使用。

CLI 使用 /compact 手动摘要，/context 查看请求快照。Web 打开 Context Inspector，点击 Load stored history 后选择 Native context 中的请求。快照含实际请求正文、工具与用量，和历史一起明文保存。自动摘要在轮次开始时按对话序列化长度 64000 字符触发，保留最近两轮及当前输入。摘要另计模型费用，过长消息会截断，请以历史原文为准。

高级用法可用 OWNERFLOW_MODEL、OWNERFLOW_WORKER_MODEL、OWNERFLOW_BASE_URL 和 OWNERFLOW_API_KEY 覆盖配置。覆盖服务地址时请同时提供对应密钥。原有 dev:coordinator 和 dev:web 仍可单独调试。真实协作测试可设置上述模型、接口、密钥及 OWNERFLOW_RUNTIME=native 后运行 `pnpm --filter @ownerflow/coordinator native:smoke`，会产生 API 费用。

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
