# OwnerFlow 语义 Diff 与变更审阅调研

访问日期：2026-10-18（UTC+8）。本文是调研记录，不是已采纳的产品决策，也不授权引入任何外部项目或模型。

## 1. 要解决的工作流

OwnerFlow 的用户需要审阅 Owner 在一个明确任务、本轮 turn 或 checkpoint 后留下的代码变化。传统 `git diff` 能回答“哪些字节/行变了”，但不容易回答：

- 哪些函数、方法、类、导出、HTTP/MCP/API schema 或配置契约真的变了；是否把“只改参数”扩展成了接口变更。
- 改动从入口到调用者、被调用者、数据读写和测试的路径是什么，哪些未改文件可能受影响。
- Agent 是否超出任务范围，增加了无关依赖、文件、测试、迁移、生成物或行为；审阅者应先看哪一组变化。
- 当前结果属于源仓库、Owner 管理分支/worktree，还是某个 turn 的可复查 checkpoint；是否含有未提交变化。

OwnerFlow 的现有语义决定了几个约束：Coordinator 负责 Git，Owner 在自己的 managed branch/worktree 工作，用户决定何时同步源仓库；观察不能暗中修改、复制或修复文件；持久 Project Memory 的源目录才是权威。语义审阅应是只读、可复现的观察，不能把推断写成事实，也不能把审阅结果自动发给 Owner 或触发同步。背景：[README](../../README.md)、[product-direction](../design/product-direction.md)。

## 2. 证据层级和术语

审阅界面建议为每一条结论同时显示来源、基准 ref/commit、分析器版本、语言/解析状态和时间。

| 层级 | 能说什么 | 不能越界成什么 |
| --- | --- | --- |
| Git/解析器静态事实 | 两个对象的 tree/OID、路径状态、AST 实体增删改/移动、签名/导出变化、已解析的引用/调用边、锁文件/配置/测试路径变化、解析错误 | “行为等价”“一定会破坏线上功能” |
| 规则/图算法结果 | 从已解析图可到达的 callers/callees、静态 blast radius、候选受影响测试、入口和数据读写边、超出用户声明范围的信号 | 未解析动态调用、反射、运行时配置或外部服务的真实影响 |
| 可选 LLM 解释 | 根据已引用 diff/静态事实给出改动意图、流程摘要、风险问题和审阅顺序 | 无证据的根因、确定的安全/正确性结论、替用户批准或修改代码 |
| 推断/盲区 | “可能扩大范围”“可能需要人工核对”“无法判断”及原因 | 伪装成静态事实的风险分数或“安全”结论 |

即使某个项目称为 semantic diff，实际通常是语法结构或实体级 diff；“语义”在本文不等于形式化语义等价。

## 3. 候选项目对照（已核实仓库内容）

维护度数字是 GitHub 页面在本次访问时的快照，只是活动信号，不是质量或安全保证；项目 README 的 benchmark/营销数字未独立复现。

| 项目 | 已确认的能力与适配价值 | 语言、UI、许可证与活动信号 | 边界/风险 |
| --- | --- | --- | --- |
| [Ataraxy-Labs/sem](https://github.com/Ataraxy-Labs/sem) | Tree-sitter 实体级 diff（函数/方法/类）、重命名/结构哈希、`find --callers/--refs`、`impact --diff --tests`、`certify`（签名变化、caller/callee、测试、静态引用锥）、`graph --dataflow`，JSON/Markdown/HTML 输出和 MCP。其 README 还明确说明 cache 在仓库外、云查询 opt-in。 | README 声称 28 种语言；仓库页面显示 MIT OR Apache-2.0，约 708 commits、3.4k stars、3 issues（2026-10-18 快照）。 | 与 OwnerFlow 目标最接近，但调用/引用图仍是静态解析结果；动态 dispatch、反射、生成代码和未识别 parser 会漏边。应先验证输出 schema、版本和 parser 覆盖，再考虑以进程/适配器方式使用；不能只凭 README 判断生产可靠性。 |
| [Ataraxy-Labs/inspect](https://github.com/Ataraxy-Labs/inspect) | README 描述 entity-level PR triage：text/syntax/functional 分类、依赖图 blast radius、public API 信号、Union-Find 逻辑分组、风险排序，并提供 6 个 MCP 工具（triage/entity/group/file/stats/risk map）；LLM review 可选。 | 仓库页面约 140 commits、204 stars、5 issues；有 `LICENSE.md`，但页面未在本次核实中给出可直接归类的许可证名称，需法律/源码核查。 | 风险分数、benchmark（README 自报）是启发式或项目自测，不应在 UI 中呈现为事实。适合借鉴“先静态 triage、再模型解释”的交互边界；不宜无审查复制其 hosted API/数据处理。 |
| [jamesaphoenix/diff-core](https://github.com/jamesaphoenix/diff-core) | README 描述 Tree-sitter symbol graph、入口识别、forward reachability、跨调用链 data flow、风险/中心性/不确定性排序、flow groups、flow graph、replay、评论和 Tauri/VS Code UI；支持 `--base/--head`、range、staged/unstaged。 | MIT；约 449 commits、28 stars、0 watchers、7 forks；仓库含 CLI、Tauri UI、VS Code extension 和 1600+ 测试声明。 | 公开仓库较新/采用度信号低；“30+ framework”与 LLM refinement 是 README 声明，须自行验证。其三栏 UI 和 replay 很适合作为 UX 参考，但不应假定图边或模型排序正确。 |
| [Wilfred/difftastic](https://github.com/Wilfred/difftastic) | 成熟的 Tree-sitter 结构化 diff；理解语法节点、格式重排、Git 集成，未知扩展名退回行 diff，解析错误默认退回行 diff。 | MIT；vendored parser 另有 MIT/Apache 许可证；约 15,973 commits、26k stars、234 issues、45 PR（页面快照）。 | 只解决单文件/目录结构化展示，不提供跨文件调用图、数据流或审阅 UI；官方明确已知大改动性能/内存问题，且不做 patch/merge。可作为底层显示或 fallback 参考。 |
| [afnanenayet/diffsitter](https://github.com/afnanenayet/diffsitter) | Tree-Sitter AST diff，忽略格式噪声，可按节点过滤，提供 Git difftool；README 明示支持 Bash/C#/C++/CSS/Go/Java/OCaml/PHP/Python/Ruby/Rust/TS/TSX/HCL。 | MIT；约 781 commits、2.4k stars、14 issues、20 PR；README 自称“work in progress and nowhere close to production ready”。 | 单文件语法 diff，没有变更影响/调用图/审阅 UI；明确的 WIP 声明应保留在选型风险中。 |
| [GumTreeDiff/gumtree](https://github.com/GumTreeDiff/gumtree) | AST/syntax-aware diff；编辑动作对齐语法，能检测移动/重命名；含目录/文件 diff viewer，并有 2014/2023/2024 AST differencing 论文和 benchmark 目录。 | 仓库 LICENSE 为 LGPL-3.0；README 列 C/Java/JavaScript/Python/R/Ruby；约 1,252 commits、1.3k stars、10 issues。 | 语言覆盖和图/影响分析不等于跨语言数据流；LGPL 组合方式需先评估。更适合研究 AST diff 算法，不是现成 OwnerFlow UI。 |
| [tree-sitter/tree-sitter](https://tree-sitter.github.io/tree-sitter/) | 官方定义为 parser generator + incremental parsing library；具备错误恢复、每次编辑快速更新的 concrete syntax tree，提供多语言 parser/binding。 | MIT；核心仓库约 6,633 commits、27.2k stars、104 issues；官方文档同时警告部分第三方 binding 可能不完整或过时。 | 这是分析基础设施，不是 semantic diff、call graph 或 impact analyzer；每种语言仍需 extractor、符号解析和边置信度。 |
| [joernio/joern](https://github.com/joernio/joern)、[CPG spec](https://cpg.joern.io/) | Code Property Graph 合并 syntax、control-flow、data-flow、类型信息，支持图查询；仓库描述 C/C++/Java/Binary/JavaScript/Python/Kotlin。 | Apache-2.0；约 3.6k stars、471 forks；当前要求 JDK 21，且每日自动发布。 | 能力更深但部署重量明显高于 OwnerFlow 当前 TypeScript Coordinator；跨语言覆盖并不意味着每种语言边精度相同。适合作为后续可选静态后端或研究对照，不适合 MVP 内置。 |
| [github/codeql](https://github.com/github/codeql)、[supported languages](https://codeql.github.com/docs/codeql-overview/supported-languages-and-frameworks/) | 官方支持编译/解释语言的 AST/语义查询、call graph/data-flow 查询；文档列 C/C++、C#、Go、Java/Kotlin、JavaScript/TypeScript、Python、Ruby、Rust、Swift 等版本范围。 | 仓库中的 libraries/queries 为 MIT；CodeQL CLI/engine 在 README 明确是另行许可，闭源代码使用需单独商业许可。 | 功能适合高价值安全/影响查询，但 build database、编译器和运行成本高；不能把 MIT query 仓库误当作整个引擎许可证。 |
| [semgrep/semgrep](https://github.com/semgrep/semgrep)、[Code overview](https://docs.semgrep.dev/semgrep-code/overview/) | 规则驱动 AST/pattern/data-flow 检查；仓库列 30+ 语言。官方文档确认 CE 是单函数分析，Pro/Code 才有跨函数/跨文件能力；规则和结果可解释。 | LGPL-2.1；约 10,383 commits、17.1k stars、890 issues；成熟度和活动很高。 | 主要是 SAST/规则查找，不是通用 entity diff 或审阅流程。CE 的跨文件/调用影响边界尤其要显示出来；平台/Pro/AI 能力和本地开源 CE 不应混称。 |

学术依据：[GumTree fine-grained differencing (ASE 2014)](https://doi.org/10.1145/2642937.2642982)、[Hyperparameter Optimization for AST Differencing (TSE 2023)](https://doi.org/10.1109/TSE.2023.3315935)、[Fine-grained, accurate and scalable source differencing (ICSE 2024)](https://doi.org/10.1145/3597503.3639148)、[Large-Scale Study of Call Graph-based Impact Prediction](https://arxiv.org/abs/1812.06286)、[CG-Diff: Organizing Code Changes Around Call Graphs](https://arxiv.org/abs/2609.32057)。论文能支持算法/研究方向，不能证明某个项目的实现覆盖或 UX 质量。

## 4. 最小可行 UX（基准先于解释）

建议先做只读的 `Review snapshot`，每次分析固定保存：源仓库 canonical root、三个对象的 commit/tree OID、当前 index/worktree 状态、分析器和 parser 版本、解析错误、生成时间。不要比较浮动的“当前分支”而不显示 ref/OID。

| 对比基准 | 用途 | 需要明确展示 |
| --- | --- | --- |
| 源仓库 `source HEAD`（或用户指定 merge-base）→ Owner branch `HEAD` | 看 Owner 分支相对源仓库的全部待集成变化 | source/owner ref、是否 ancestor、提交范围、未提交文件是否排除 |
| Owner 上一 checkpoint → 本轮 checkpoint | 看本轮 turn 新增内容，定位 Agent 是否在本轮扩大范围 | 两个 immutable checkpoint OID/时间、对应 turn id、checkpoint 是否包含 staged/unstaged |
| Owner checkpoint → 当前 worktree | 看自 checkpoint 后的未提交草稿，避免漏审 | index 与 worktree 分开列出；明确“未提交”而非伪装成分支提交 |
| Owner branch → 最新源 HEAD | 同步前预检；解释落后、分叉或潜在冲突 | 沿用 Git 集成的 ancestry 事实，不执行 merge/修复 |

首屏可以是三栏但保持证据顺序：

1. **范围和事实摘要**：基准 OID、文件/实体增删改、解析状态、依赖/锁文件、测试与生成物、静态 API/signature 变化。
2. **变更实体与关系**：按入口→调用链→叶节点分组；节点标明 `changed / unchanged context / unresolved`；边标明 `static direct / static transitive / unresolved`，点击回到原始 diff。
3. **影响与审阅队列**：导出/API schema、调用者、数据读写、候选测试和配置风险；排序依据可展开，不显示无来源的“安全/正确”。

“只改参数却改了接口”的首个可见信号应是：签名/导出/schema diff、外部 callers、依赖或文件范围扩张、测试范围变化，并显示“这是范围信号；需按任务意图确认”，而不是自动拒绝或中断 Agent。若用户提供任务约束，模型可以把“参数-only”与静态证据并列，但结论必须标为推断。

每一组都应有“查看原始 line diff”和“查看静态证据”入口。用户可以隐藏模型层，模型结果不得改变 Git 状态、Owner 对话、Worker lease 或同步流程。

## 5. 静态事实层与可选模型层

### 静态层（默认、可复现）

- Git：tree/OID、路径状态、rename/copy、提交范围、index 与 worktree 分离、未跟踪/删除/二进制和 submodule。
- 语法/实体：文件 parser 成功与否、函数/类/方法/导出边界、签名/类型/装饰器变化、格式-only 变化、重命名候选；无法解析时退回普通 diff，并明确降级。
- 引用/调用/模块：已解析 direct caller/callee、imports/exports、静态可达 cone；每条边携带语言、resolver、置信标签和 unresolved 计数。
- 数据与接口：读/写文件、环境变量、网络/数据库/队列/CLI/HTTP/MCP 入口等规则命中；schema、配置、lockfile、迁移和生成物作为独立类别。
- 测试：根据项目已有配置和静态 reachability 给出“候选受影响测试”；不能把候选列表说成“已运行”。运行结果另列命令、退出码和 commit。

### 模型层（显式 opt-in）

只向模型传递已选实体的 before/after、静态关系和任务约束；默认本地模型或用户明确选择的 provider，显示数据范围、模型、prompt 版本、耗时和失败原因。输出结构应强制包括：

- `summary`：引用具体文件/实体/行，不能凭空引入未提供的代码；
- `why_review`：解释为何排在前面，区分静态数值和模型判断；
- `possible_scope_mismatch`：仅是待核对问题，附用户约束与证据；
- `unknowns`：动态调用、运行时配置、外部依赖、解析错误；
- `confidence` 与证据引用。

LLM 可以把分散文件重组为流程、说明可能行为和提出问题，但不能替代编译器、测试、静态调用图或用户批准；模型失败/超时应保留静态层，不应生成空白的“无风险”结论。`sem` 的 JSON/certificate、`inspect` 的 triage/entity MCP 和 `diff-core` 的 structural→heuristic→optional LLM 三层都说明了这种分层是可行方向，但它们的风险分数/benchmark 仍需按本地项目校验。

## 6. 可靠性、跨语言与性能权衡

1. **解析和语法边界**：Tree-sitter 适合增量解析和错误恢复；但 grammar、预处理器、宏、模板、生成代码和新语言特性会造成缺节点/错节点。像 difftastic 一样保守退回 line diff，并将 `parser unavailable/parse errors` 作为一等状态。
2. **调用/数据流边界**：静态 direct edge 是“分析器在这个版本看到的引用”，不是运行时必达；动态语言、反射、依赖注入、别名、插件、跨仓库调用和网络边通常 unresolved。显示边类型和未解析计数，宁可多报候选影响也不要伪造确定性。
3. **行为正确性**：AST/entity 相同不代表语义相同；数据流路径存在不代表运行时可达。任何“没有影响”“安全”“通过”的文字必须由相应 compiler/test/tool 的实际结果支撑。
4. **语言策略**：MVP 先覆盖 OwnerFlow 自身 TypeScript/JavaScript/JSON/YAML 等高频文件，使用明确版本的 parser/extractor；其他语言保持普通 diff 或独立适配器。CodeQL/Joern 的广覆盖依赖 build/编译器和各语言专用模型，不能以“支持 N 种语言”替代边精度证据。
5. **性能**：对两个 checkpoint 的变化先做 Git path filter，再只解析 changed entities 及有限 hop 的邻接锥；repo 图和 parser cache 放 OwnerFlow 数据目录或系统 cache，不能污染源仓库。大图按需加载、节点/边/模型 token 设置上限，UI 先显示摘要再懒加载图；全量跨语言 CPG/CodeQL 应是显式后台任务。difftastic 已公开“大改动可能较慢且占内存”的已知问题，说明不能默认每次 turn 阻塞聊天。
6. **隐私与许可证**：静态层可本地完成；模型层默认关闭并需显示传输范围、provider 和保留策略。引入代码需分别核查 MIT/Apache、LGPL 和 CodeQL CLI 的商业许可，不能只看 GitHub 顶部标签；Tree-sitter vendored grammars 也可能有不同许可证。

## 7. 建议的小步路线（供讨论）

这是可验证的候选顺序，不是批准的 roadmap：

1. **证据基线**：只读生成 snapshot，支持 source/Owner/checkpoint 四种基准，展示 OID、未提交状态、原始 Git diff 和解析失败；建立 JSON schema 与 fixture，覆盖“参数-only”“改签名”“新增依赖”“无关测试/文件”“格式化”“rename”。
2. **实体 diff**：在 TypeScript/JavaScript 先接 Tree-sitter 或经过许可评估的独立 CLI；展示 function/class/export/signature 变化、format-only 和 parser confidence，始终保留 line diff。
3. **静态关系与范围信号**：加 imports/exports、caller/callee、依赖锁文件、HTTP/MCP/schema 规则和候选 tests；只给“静态影响 cone/范围信号”，不自动判定任务失败。
4. **审阅 UX**：加入按入口/数据流分组的 bounded graph、原始 diff 跳转、事实/推断过滤、unknowns/解析状态；让用户标记已审阅，结果绑定 snapshot OID，避免 ref 漂移。
5. **可选模型解释**：模型只读静态证据和用户约束，输出引用、置信度、未知项；对照人工 fixture 评估漏报/误报、时间、token 和隐私，不满足门槛时保留静态层。
6. **后续语言后端**：按真实项目语言逐个增加 parser/resolver；对需要 build 的语言再评估 CodeQL/Joern，作为独立可选分析器，不把重量依赖放进首个 UI/Coordinator 路径。

## 8. 未决问题

- “本轮 checkpoint”由谁创建、何时冻结、是否包含 staged/unstaged/未跟踪文件，如何在 Coordinator 重启后保持不可变？
- 用户任务约束从哪里来：显式 review intent、Owner prompt、Project Memory，还是人工输入？哪些内容可以安全送入模型？
- OwnerFlow 是否只审 Owner 分支，还是也审 Worker worktree/Worker checkpoint？同一文件的多 Worker 变化如何排序并防止误归因？
- API/schema/配置的项目规则由谁声明；没有框架配置时，哪些规则可跨语言可靠识别？
- 是否只做本地分析；若允许 provider，如何实现逐次 consent、敏感路径过滤、审计和失败回退？
- 静态 edge 的最低置信标准是什么；何时显示“unknown”而不是猜测？如何评估 parser 更新带来的图漂移？
- 图、模型摘要和评论是否需要持久化到 OwnerFlow data；如何避免把推断写进 Project Memory 或 source repo？
- 最小性能目标（例如首次分析/增量分析的时间、图节点/边上限、模型 token 预算）及不同仓库规模的降级策略是什么？
- 引入 `sem`、`difftastic`、`diff-core` 或其他实现前，谁负责许可证、依赖供应链、二进制分发和升级维护审查？

### 直接资料（本次访问）

- OwnerFlow：[README](../../README.md)、[产品方向](../design/product-direction.md)。
- 语法/结构化 diff：[difftastic README](https://github.com/Wilfred/difftastic)、[difftastic parsing internals](https://github.com/Wilfred/difftastic/blob/master/manual/src/parsing.md)、[diffsitter README](https://github.com/afnanenayet/diffsitter)、[GumTree README](https://github.com/GumTreeDiff/gumtree)。
- 解析基础：[Tree-sitter introduction](https://tree-sitter.github.io/tree-sitter/)。
- 影响/图分析：[sem README](https://github.com/Ataraxy-Labs/sem)、[inspect README](https://github.com/Ataraxy-Labs/inspect)、[diff-core README](https://github.com/jamesaphoenix/diff-core)、[Joern CPG](https://docs.joern.io/code-property-graph/)、[CodeQL data flow](https://codeql.github.com/docs/writing-codeql-queries/about-data-flow-analysis/)、[Semgrep Code overview](https://docs.semgrep.dev/semgrep-code/overview/)。
- 学术资料：GumTree [ASE 2014](https://doi.org/10.1145/2642937.2642982)、[TSE 2023](https://doi.org/10.1109/TSE.2023.3315935)、[ICSE 2024](https://doi.org/10.1145/3597503.3639148)、call-graph impact [arXiv 1812.06286](https://arxiv.org/abs/1812.06286)、CG-Diff [arXiv 2609.32057](https://arxiv.org/abs/2609.32057)。
