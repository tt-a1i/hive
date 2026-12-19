# 一条派单为什么会到两次

[实验计划 #90](https://github.com/tt-a1i/hive/issues/90) · [模型与源码对照](MODEL.md) · [验证基线 a0cf21d](https://github.com/tt-a1i/hive/tree/a0cf21d4e0c77877add0ebbd150a65dabb0551b0)

**建议优先修同一次运行内的重复投递。** 一条普通派单只发了一次，成员的启动提示还没就绪时，再对它发一次启动请求。两个请求共用一个 Worker 进程，接收端却读到两个相同 ID 的完整派单。最后数据库里只看到一条正常的 `submitted` 记录和一个送达时间。

另一种重复需要分开讨论。进程在 PTY 写完、SQLite 确认前退出，重启后恢复逻辑可能重发。仅靠派单表无法区分它和写入前退出。下面的实验没有让模型执行真实业务，不能据此断言代码被改了两遍。

## 1. 无需崩溃的复现

1. 在一个 workspace 里让 Orchestrator 的真实 `team send Reader ordinary` 发给尚未配置启动命令的 Worker。确认任务已排队，再配置接收端。
2. 保持接收端尚未出现输入提示。用桌面会话调用 `POST /api/workspaces/{workspace}/agents/{worker}/start`，收到 201 后再次调用。确认返回同一个 `run_id`，且任务创建时间早于这次运行的开始时间。
3. 让接收端显示就绪提示。按顺序记录完整、已提交的 `kind="dispatch"` 信封里的 ID，另发一条独立的尾随任务确认前面的输入都已处理。统计时排除尾随任务。
4. 对照组只调用一次启动接口。另一种触发方式是预先配置 Worker，让 `team send` 自动启动它，在就绪前再发一次界面启动请求。

```mermaid
sequenceDiagram
    participant A as 发送或首次启动回调
    participant D as SQLite 派单表
    participant B as 另一启动回调
    participant T as 同一个 Worker PTY
    A->>D: queued → submitted，领取成功
    A->>T: 开始写入，完成回调尚未落账
    B->>D: 创建时间早于本次启动，delivered_at 为空
    B->>D: submitted → queued → submitted
    B->>T: 再次安排输入，和第一份串行写
    T-->>A: 输入通道完成
    A->>D: 较早的写入回调可确认当前记录
    Note over T: 接收端记录两个相同的派单 ID
    Note over D: 一行记录，一个 delivered_at
```

图中写入与回调表示因果关系。精确的两次提交时刻来自接收端，数据库状态变化来自单独的 SQL 观测。两者没有共用时钟，不能据此推断微任务的精确先后。

| 真实 HTTP、SQLite 和 PTY，连续 5 轮 | 每轮目标运行数 | 每轮目标信封数 |
| --- | ---: | ---: |
| 排队后启动一次 | 1 | 1 |
| 排队后，同一就绪屏障前启动两次 | 1 | 2 |
| 同上，去掉 SQL 观测触发器和第二条数据库连接 | 1 | 2 |
| 发送自动启动后再发一次启动请求，创建早 1 毫秒（5 轮中的 3 轮） | 1 | 2 |
| 同上，创建与启动在同一毫秒（其余 2 轮） | 1 | 1 |

表中数据取最终连续 5 轮。固定时序的实验不能估计线上发生率。自动启动的分组由程序实际记录的毫秒值决定，测试按两者关系分别断言。接收端是响应交互提示的 Node 程序，使用真实 PTY，没有联网请求模型。

**原因。** [两次启动可以返回同一运行](../../../src/server/agent-runtime.ts#L97-L131)。[每个调用者又会安排一次启动后处理](../../../src/server/runtime-store-helpers.ts#L459-L517)。[恢复扫描](../../../src/server/team-operations.ts#L443-L475)用派单的创建时间推断是否属于上一次运行。旧派单也可以刚被当前运行领取。扫描会把它重新排队，第二次条件更新照样合法。[写前检查](../../../src/server/team-operations.ts#L525-L538)只看到 `submitted`。串行输入可以依次写出两份。

**下一步。** 单独修复时先保留一个只允许一份信封的回归断言。可以比较两种约束。一种是同一运行只安排一次启动扫描，另一种是恢复扫描只处理本次运行之前已经在途的尝试。前者还需覆盖发送自动启动和 UI 启动各走一条路径的情况。直接删除未确认记录的重试会漏掉确实没有写入的任务。本次未改投递策略。

## 2. 强制退出与重启

在临时目录里启动真实 runtime 子进程、SQLite 和 PTY。测试在指定的账本调用边界暂停子进程。对于已经写入的组，父进程还要等独立接收端读到信封，才发送 `SIGKILL`。检查旧接收端退出，再打开原数据库，核对现场，手动启动 Worker。没有用固定等待推断投递成功。

```mermaid
sequenceDiagram
    participant H as 原 runtime
    participant D as SQLite
    participant W as 接收端
    participant R as 重启后的 runtime
    H->>D: 领取，submitted
    alt 写入前退出
        Note over H,W: 旧接收端未读到信封
    else 写入后、确认前退出
        H->>W: 旧接收端记录一份
    else 写入后并成功确认
        H->>W: 旧接收端记录一份
        H->>D: 写入 delivered_at
    end
    Note over H: 强制退出
    R->>D: 重开后用户手动启动
    alt 未确认且早于新运行
        R->>W: 新接收端再收到一份
    else 已确认
        Note over R,W: 不再投递这条派单
    end
```

| 退出点 | 重开时的派单记录 | 旧接收端 | 新接收端 | 合计 |
| --- | --- | ---: | ---: | ---: |
| 领取刚成功，尚未写入 | submitted，未确认 | 0 | 1 | 1 |
| 实际写入完成，确认语句执行前 | submitted，未确认 | 1 | 1 | 2 |
| 确认已提交 | submitted，已确认 | 1 | 0 | 1 |
| 真实 SQLite 确认语句被临时触发器中止，随后退出 | submitted，未确认 | 1 | 1 | 2 |

上述结果每组重复 5 轮。另用无观测装饰的真实 HTTP 启动接口复核确认前退出的情况，也读到两份。重启默认保持成员停止。尾随信封证明重启后的接收端已经工作，恢复摘要里引用的派单文字不计入收件。

未确认只表示账本缺失确认。这个接收端在旧 PTY 关闭时退出了，其他 CLI、已经启动的外部子进程或远端服务可能有不同的行为。要承诺外部操作只执行一次，需要操作目标自身的去重或可核对的回执。实验没有验证这样的保证。

## 3. 三种方法各自提供了什么

| 方法 | 新证据 | 本机参考耗时与维护工作 |
| --- | --- | --- |
| 普通测试 | 5 个既有文件 30 项通过。额外控制发送先赢、重放先赢、取消、汇报和失败回队。已有重启测试通过预置行验证恢复决策，单看最终行分不出一次或两次输入。 | 既有 5 文件 9.08 秒。维护可控回调和账本断言。 |
| 运行时验证 | 真实收件与状态转换同时观测，复现同次运行重复和丢确认后的重发。去掉 SQL 观测也能复现前者。 | 新实验共 4 文件 27 项，含单元和检查器测试，5 轮中位 15.16 秒。成本集中在真实进程、启动提示和退出清理。 |
| TLA+ 与 TLC | 用同一套动作区分每次排队只领取一次、同一运行只写一次、跨崩溃只写一次。还给出了相同毫秒下进展条件不成立的反例。 | 6 个配置，参考运行共 3.71 秒。需随恢复条件、异步边界和协议演进维护模型。 |

先读代码提出同一运行可能被重新领取的假设，再用 TLC 得到短路径，最后用 HTTP 验证。崩溃窗口已在 #90 中提出。不能把每个反例都归为模型独立发现的新缺陷。

在这台 macOS arm64 主机上使用 Node 22.23.3、pnpm 10.30.3。重跑三组验证均无需模型调用。首次开发到联合对照和静态检查约 23 分钟墙钟，包含读代码、准备工具与调试，未单独计量人工审阅。各方法交叉开发，不能据此比较独立开发成本。

**建议保留小模型，按需运行。** 同一派单在正常发送、启动重放、取消和失败补偿之间交接时值得检查。常规修改优先用可控回归。改动恢复判断前再跑完整实验。暂不设置 TLC 门禁。

## 4. 复跑

需要已安装仓库依赖的干净 checkout。本次在 macOS 验证，未在 Linux 或 Windows 复跑。两组真实进程实验用 POSIX 环境，在 Windows 跳过。先用 `pnpm build` 生成这个 checkout 的内部 `team` 程序。所有 Vitest 用例都通过项目的测试入口运行。

```sh
pnpm build
pnpm test tests/unit/dispatch-claim.test.ts tests/unit/team-replay-recovery.test.ts tests/unit/team-atomicity.test.ts tests/server/team-send-queued-replay.test.ts tests/server/team-replay-submitted.test.ts

export HIVE_DELIVERY_TRACES="$(mktemp -d)"
HIVE_DELIVERY_EXPERIMENT=1 pnpm test tests/unit/delivery-trace.test.ts tests/unit/dispatch-delivery-order.test.ts tests/server/dispatch-delivery-crash.test.ts tests/server/dispatch-delivery-overlap.test.ts
```

第二条测试命令启用独立实验。成功表示观察结果与本次基线一致，其中包括已复现的重复。正常测试不会把已知重复当作产品要求。修复后应把对应的实验断言改成单份收件的回归测试。证据目录每次用新路径，只导出实验 ID、事件与计数，不保存提示词或终端正文。

将 [TLA+ v1.8.0 发布页](https://github.com/tlaplus/tlaplus/releases/tag/v1.8.0) 的 `tla2tools.jar` 放在仓库外，设置 `TLA2TOOLS_JAR` 指向它。用 Java 21，`java` 在 PATH 或设置 `JAVA_HOME`。脚本会校验发布包的 SHA-256，无需给 Hive 增加依赖。

```sh
export TLA2TOOLS_JAR="$HOME/tools/tla2tools.jar"
node docs/validation/dispatch-delivery/check-model.mjs --compare
```

省略 `--compare` 可以只跑 TLC。跨平台检查模型时可用此方式。带 `--compare` 需要前面真实进程实验的完整输出。脚本打印证据目录，保存每组日志、反例和 `summary.json`。预期反例必须命中对应性质并通过状态检查。错误的性质、解析错误、意外通过或缺少轨迹都会让命令失败。详见[模型边界、结果与源码位置](MODEL.md)。
