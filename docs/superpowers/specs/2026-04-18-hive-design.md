# Hive 设计基线

本文保留 2026 年 4 月设计中仍由代码和测试引用的恢复、成员状态和任务图约定。章节编号沿用原稿，已过期的实现草案、命令示例和里程碑清单可查[历史版本](https://github.com/tt-a1i/hive/blob/9eb45f7d8ff273943d0cf49aa2ec13d8f5d9d706/docs/superpowers/specs/2026-04-18-hive-design.md)。

当前约束见 [AGENTS.md](../../../AGENTS.md)、[领域术语](../../../CONTEXT.md)、[设计决策](../../design-decisions.md)与[任务内协作修订](2026-09-05-task-collaboration.md)。安装、启动和预设说明见 [README](../../../README.zh.md)。

## 3. 核心概念

### 3.1 Agent

同一 workspace 有一个 Orchestrator 和若干 Worker。每个成员运行在 runtime 管理的独立 PTY 中。工作目录默认共享项目根，workflow 调用可单独选择临时 worktree。

### 3.2 Role Template（角色模板）

[角色模板](../../../src/server/role-templates.ts)描述职责，[命令预设](../../../src/server/command-preset-defaults.ts)决定启动方式。角色说明在启动和恢复时提供。成员已有的角色和分工在收到新派单时继续有效。

### 3.3 Communication Protocol

#### 3.3.1 `team` CLI

[命令入口](../../../src/cli/team.ts)和运行中的 `team guide core` 提供可用命令。主控按成员名称派单，Worker 用报告结束自己的派单。发送是异步的，提问可以等待答复。命令权限由[服务端](../../../src/server/team-authz.ts)检查。

#### 3.3.1.1 `team` CLI 的部署模型

[`team` 和 `team.cmd`](../../../scripts/prepare-build-artifacts.mjs) 随包放在 `dist/bin/` 下。[PTY 启动](../../../src/server/agent-run-bootstrap.ts)把该目录放到子进程 PATH 前端，同时传入端口、工作区、成员身份和当前运行的凭据。这样预置和自定义 CLI 都能调用同一版本的工具，无需全局安装。

#### 3.3.4 协作边界

成员可以在相关派单内提问、回答和补充。跨 workspace 通信、成员自行派单均被禁止。报告时必须确认新增输入，见[派单关系、报告水位和恢复](2026-09-05-task-collaboration.md)。

### 3.4 Task Graph（任务图）

任务图就是项目根目录下的 **`.hive/tasks.md`**——一份普通的 GFM task list：

```markdown
- [x] 设计 schema @Alice
- [ ] 实现登录接口 @Alice
  - [ ] POST /login
  - [ ] POST /logout
- [ ] 写单元测试 @Bob
- [ ] code review @Eve
```

[任务文件服务](../../../src/server/tasks-file.ts)同步文件变更。主控和用户都可以编辑文件。`@名字` 是可选标注，见 §6.6.2。缩进只表达子任务，依赖关系由行尾的 `[needs: #2, #5]` 单独表达。查询可开始的任务用 `team next`，语法见 `team guide tasks`。

### 3.5 Crash 与恢复模型

#### 3.5.1 四种 "agent 不在了" 的场景

| 场景 | 触发 | 应对 |
|---|---|---|
| **A. 单个成员异常退出** | PTY 以非零退出码结束 | 显示 `stopped` 和退出信息，由用户决定是否重启 |
| **B. 用户主动停止或删除** | 选择 Stop 或 Delete | 停止后显示 `stopped`，删除时移除成员 |
| **C. 成员正常退出** | PTY 以零退出码结束 | 显示 `stopped`，保留手动重启入口 |
| **D. runtime 重启** | 用户重新启动服务或机器 | 常驻成员均为 `stopped`，由用户选择 Restart 或 Restart All |

#### 3.5.2 传输层断开（runtime 不可达）

断线只表示前端暂时无法确认 runtime 的状态。保留最后一次看到的成员状态、未结派单数、任务图和终端内容，标记连接已过期。用户可以查看、滚动和复制缓存内容。禁用依赖连接的写入操作，特别是终端输入与任务图编辑。

基线交互约定是断开后先显示重连提示，断开累计达到 5 秒且重试至少两次才升级为持续告警。机器睡眠时间不计入，用户可以手动重试。

各浏览器标签页分别处理断线和重连。连接恢复后重新读取 runtime 状态。若 runtime 已经重启，按照 §3.5.1 的 D 场景恢复。浏览器重连不会自动启动成员。终端回放仅用于显示，不能当作成员恢复上下文或投递回执。旧页面和当前终端协议的兼容边界见[终端兼容说明](../../terminal-runtime-compatibility.md)。

#### 3.5.3 两层恢复策略

- **Layer A** 优先使用 CLI 原生会话。可用性取决于启动配置、已捕获的会话标识以及 CLI 保留的本地历史。见[启动预设](../../../src/server/preset-launch-support.ts)和[会话存储](../../../src/server/agent-session-store.ts)。
- **Layer B** 原生会话不可用时，使用[恢复摘要](../../../src/server/recovery-summary.ts)。摘要包含成员角色、任务文件、近期交流、开放派单和未答问题。按成员身份选择相关记录。当前责任由派单账本决定，不能靠历史 send/report 的先后顺序配对。
- 两种方式都不能保证模型已理解全部上下文。摘要不使用 PTY 输出或系统消息包装还原对话。正常退出和崩溃的提示须区分，见[恢复集成测试](../../../tests/integration/layer-b-fallback.test.ts)。

### 3.6 Agent 状态机

#### 3.6.1 三态定义

| 成员状态 | 条件 |
| --- | --- |
| `stopped` | PTY 已停止，仍可能有未结派单 |
| `idle` | PTY 运行中，未结派单数为零 |
| `working` | PTY 运行中，有未结派单 |

#### 3.6.2 状态来源

派单增加责任数，报告或取消结算对应责任。只有最后一份责任结算后，运行中的 Worker 才回到 `idle`。PTY 退出时成员和本次运行都进入 `stopped`。重新启动后，根据仍然开放的责任确定状态。

#### 3.6.3 已知限制

不能根据终端输出、静默时长、超时或用户界面断线判定完成。接入就绪由 runtime 观察，`team status` 用于显式备注。进度、问题、答复均不结算派单。

#### 3.6.4 队列长度展示

`pending_task_count` 包含 `queued` 与 `submitted` 的派单。重启时[工作区存储](../../../src/server/workspace-store.ts)根据[派单账本](../../../src/server/dispatch-ledger-store.ts)重建计数。停止成员不会自动清空该计数。

#### 3.6.5 连接状态

连接是否过期只影响展示与写入能力。显示层把连接状态与成员三态、未结派单数分别处理。见 §3.5.2、§6.3 和 §6.6.4。

## 4. 系统入口

- [HTTP 路由](../../../src/server/routes.ts)负责请求分发。[终端](../../../src/server/terminal-ws-server.ts)和[任务文件](../../../src/server/tasks-websocket-server.ts)各有 WebSocket 通道。
- [成员启动](../../../src/server/agent-run-starter.ts)、[输入投递](../../../src/server/agent-stdin-dispatcher.ts)与[退出处理](../../../src/server/agent-run-exit-handler.ts)管理 PTY 生命周期。
- [SQLite 版本迁移](../../../src/server/sqlite-schema.ts)定义数据库结构。[数据目录](../../../src/cli/hive-data-dir.ts)中的 [`runtime.sqlite`](../../../src/server/runtime-database.ts) 保存运行数据。任务文件保留在项目内。

## 6. 桌面展示

### 6.3 Worker 卡片

[卡片状态](../../../web/src/worker/worker-status.ts)使用 §3.6 三态。退出码用于说明停止原因。任务图和成员之间的联动见 §6.6.6。

### 6.6 任务图抽屉

[任务图抽屉](../../../web/src/tasks/TaskGraphDrawer.tsx)提供渲染和原始 Markdown 编辑两种视图。文件在编辑期间被外部修改时，由用户选择重新加载或保留本地修改，见[文件同步](../../../web/src/tasks/useTasksFile.ts)。

#### 6.6.1 层次与缩进

- **Indent guide line**：每级嵌套加一条 subtle 灰色竖线，让父子关系一眼可见
- **视觉深度限制 3 级**：4 级及以上的子任务统一前缀 `▸`，不继续视觉嵌套（鼓励 orch 在 markdown 层就扁平化深嵌套）
- **长行换行**：单行任务文本超过抽屉宽度时换行，**第二行起左侧与文本起点对齐**（不与 checkbox 对齐），避免视觉断层

#### 6.6.2 Assignee chip 与 `@` 语法

- `@<worker_name>` 渲染为 **图标 + 名字 chip**，颜色由 hash-based palette 决定（见 `web/src/tasks/task-meta.ts` 的 `ownerToneFromName`——同一 worker name 跨视图始终相同 tone，给眼睛"稳定锚点"）；palette 8 色循环，6+ worker 时可能 collision（**collision 时 deterministic**：相同名字相同颜色），跟 worker 卡片配色统一推到 v0.2
- **解析 fail-soft**：仅在能精确匹配到当前 workspace 内已存在的 worker name 时渲染 chip；`email@example.com` / `@Unknown` / `@alice's task` 等 false-positive 一律按 plain text 渲染，不打断阅读
- §3.4 中 `@<worker_name>` 是 informal 约定——orch 自主判断要不要在 task 末尾标 assignee；**子任务无 `@` 时不继承父**，按未指派处理（避免"父归 Alice，子任务被误显示成 Alice 在做"）

#### 6.6.3 完成态与进度

- `[x]` 任务：文本 + chip 整体灰化 + strikethrough，视觉权重明显降低
- 父任务 `[x]` **不联动**子任务（沿用 GFM 原生语义；orch 自己负责一致性）
- 父任务右侧小字 `N/M` 显示**直接** checkbox 子任务的完成数：仅一层、非递归；非 checkbox 的 bullet（`-` 但没 `[ ]`）不算；`0/0` 不显示徽章；纯黑白文字不上色（避免引入新色系）

#### 6.6.4 Connection stale 适配

- §3.5.2 transport disconnect 期间，`connection = stale` 时**整个抽屉降饱和 + 降亮度**（跟 worker 卡片对称——§3.6.5 connection overlay 适用范围 = 卡片层 + 抽屉层，本次扩展）
- 抽屉内 task 仍展示 cached `.hive/tasks.md` 内容（断线前最后一次拉到的；见 §3.5.2 "保持可用"）
- assignee chip 的 avatar 随 chip 一同降饱和
- **写入路径 disable**（沿用 §3.5.2 principled disable）：stale 期间 checkbox `Space` 切换、行内编辑、原始 markdown 编辑器"保存"都禁用；`[复制]` 按钮和折叠/展开按钮（纯 UI 状态）保持可用

#### 6.6.5 折叠 / 展开（in-memory only）

- 父任务行加 `▾` / `▸` 按钮折叠 / 展开嵌套子任务
- **折叠状态仅前端内存**：刷新 / 关 tab / 切 workspace / WS 重连后的全量 snapshot 都会重置回全展开，**不写文件、不入库、跨 reload 不保留**
- 外部 edit（orch 改文件）触发重渲染时不尝试 reconcile 旧的 collapsed set——直接全展开

#### 6.6.6 行交互

- 鼠标 hover 一行：**右侧**仅显示一个 `[复制]` 按钮（复制该行 markdown 原文，方便 quote 给 orch）——不堆其他操作
- 点击 assignee chip → 对应 worker 卡片 **scroll-into-view + 1s 高亮**；**hover chip 不 scroll**（只 hover 高亮卡片本身），避免无意触发页面跳动
- 点击 task 文本主体 → 行内编辑（沿用本节顶部规则）
- 点击成员卡片不触发任务图反向高亮。

#### 6.6.7 Markdown 内联与键盘可达

- task body 内的 inline code `` `code` `` 和 **bold** 正常渲染（`POST /login` / `**重要**` 等常见）；**link `[text](url)` 不自动渲染为可点击**——避免误点带飞用户，保留 markdown 原文样式
- `Tab` / `Shift+Tab` 焦点移动、`Esc` 关闭抽屉、checkbox `Space` 切换

#### 6.6.8 空状态

- `.hive/tasks.md` 不存在或为空时，抽屉显示空状态卡，两条路径并列（不暗示必须由 orch 主导）：

  > 这个 workspace 还没有任务图。
  >
  > 让 orchestrator 帮你规划：在对话区告诉它你想做什么。
  >
  > 或者手动创建 `.hive/tasks.md` 开始一个 GFM task list。
