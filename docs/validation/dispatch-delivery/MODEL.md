# 派单投递模型的边界与反例

[实验报告与复跑步骤](README.md) · [模型](Dispatch.tla) · [检查与对照脚本](check-model.mjs)

## 先区分承诺和假设

本次核对的 [Hive 基线](https://github.com/tt-a1i/hive/tree/a0cf21d4e0c77877add0ebbd150a65dabb0551b0) 与 #90 最初阅读的 `18861b8` 相比，领取和恢复条件未变。用语见 [CONTEXT.md](../../../CONTEXT.md)，协议依据是[任务内协作修订](../../superpowers/specs/2026-09-05-task-collaboration.md)的「投递、停止、取消与恢复」。

| 层次 | 检查的规则 | 结论和边界 |
| --- | --- | --- |
| 实现的领取条件 | `PerQueue` 统计连续两次进入 `queued` 之间的成功领取次数 | 带状态条件的 SQL 保证最多一次。一次错误的重新排队会开启新一轮，仍然满足这条规则。 |
| 关闭与取消 | `TerminalStable` 记录首次关闭时的状态、成功领取数和开始写入数 | 关闭后不再领取或开始新输入，迟到失败不能重新排队。已过写前检查的输入可以完成。 |
| 有条件的进展 | `RetryProgress` 覆盖明确失败后还有可用尝试的情形。`RecoveredProgress` 覆盖用户手动重启后的开放未确认派单 | 若只剩一次可用且可靠的尝试，应最终确认或关闭。进程退出打断前一条义务，手动重启后适用后一条。相同毫秒是后一条的反例。 |
| 更强的候选保证 | `OncePerRun` 与 `OnceEver` 分别计数本次运行、整个历史的成功写入 | 两条均有反例。写入、接收端读到、实际业务操作和最后汇报是四件事。模型只计写入。 |

## 状态、动作与实现

一个 workspace、一个目标 Worker、一条已有的普通派单。只考虑最多两次成功领取、一次明确的写前失败、一次进程退出及手动重启。排除 workflow。两个槽位表示两次可能的投递，第一条路径可以是正常发送或第一次启动回调，第二条可以是竞争的重放或重启后的重试。槽位编号仅用于追踪，生产数据库没有这项所有权检查。

- `status` 和 `stamped` 是从 SQLite 中抽出的状态与送达时间是否存在。`pc` 是两次尝试的内存阶段，进程退出后全部丢失。`life` 区分原运行、停机、重启。
- `claims`、`inRound`、`begins`、`writes`、`runWrites` 和 `closed` 是验证者的记账变量，不能给恢复逻辑提供线索。`failed` 限制故障次数。
- 同一目标串行输入，写前只检查仍是 `submitted`。`Write` 保留了外部效果与落账之间的窗口。输入内容、部分字节、可能延续的外部进程、模型推理与业务副作用不在模型内。

| 动作 | 对应代码及简化 |
| --- | --- |
| `Init` | [正常派单](../../../src/server/team-operations.ts#L545-L611)创建并提交一条排队记录后开始。假定身份、成员、角色和请求均合法。 |
| `Claim(i)` | [条件 UPDATE](../../../src/server/dispatch-ledger-store.ts#L225-L237)由[发送](../../../src/server/team-operations.ts#L611-L719)或[重放](../../../src/server/team-operations.ts#L514-L542)发起。只保留成功更新。落败不改账本，在测试中另记 `miss`。 |
| `ReadQueued(i)` | 仅 `Split` 人为把上面的状态检查提前到独立一步，随后写入不再检查排队条件。生产没有这个动作。 |
| `LiveRecovery` | [发送自动启动](../../../src/server/routes-team.ts#L122-L149)或[桌面启动](../../../src/server/routes-workspaces.ts#L190-L223)可[复用同一运行](../../../src/server/agent-runtime.ts#L97-L131)。[启动回调](../../../src/server/runtime-store-helpers.ts#L459-L517)触发[恢复](../../../src/server/team-operations.ts#L443-L475)。对早于本次运行的未确认行，将同步扫描中的[回队](../../../src/server/dispatch-ledger-store.ts#L243-L252)与紧接着的领取折叠成一步。只探索旧写入已开始或已完成的重叠。 |
| `Begin(i)` | [写前检查](../../../src/server/agent-stdin-dispatcher.ts#L222-L243)与[串行队列](../../../src/server/agent-stdin-dispatcher.ts#L268-L327)。不把排队本身算作开始输入。关闭后被跳过的调用不能进入此步。 |
| `Write(i)` | [写入路径](../../../src/server/agent-stdin-dispatcher.ts#L243-L263)完成一次输入。不同 CLI 的终端交互收敛为一个动作。 |
| `Confirm(i)` | [成功回调](../../../src/server/team-operations.ts#L244-L264)执行[首次确认](../../../src/server/dispatch-ledger-store.ts#L254-L269)。旧回调只要看到 `submitted` 也可落账。确认失败后立即退出与确认前退出留下同样的持久状态。 |
| `FailBeforeWrite(i)` | [发送失败](../../../src/server/team-operations.ts#L611-L659)或[重放失败](../../../src/server/team-operations.ts#L482-L514)的可回队子集。只注入明确未完成写入的故障。就绪超时的取消归入关闭。 |
| `Close(s)` | [汇报和取消事务](../../../src/server/dispatch-ledger-store.ts#L340-L405)首次成功后生效。假定已满足水位和权限，不验证其内部逻辑。 |
| `Crash` | 进程丢失外部事件。丢弃回调与输入队列，保留已提交记录。用[真实子进程强制退出](../../../tests/server/dispatch-delivery-crash.test.ts)验证。 |
| `ManualStart` | [用户启动](../../../src/server/runtime-store-helpers.ts#L459-L517)后执行[恢复筛选](../../../src/server/team-operations.ts#L443-L475)。假定目标、序列范围与排除 ID 已匹配。`queued` 可早于或等于启动时间，未确认的 `submitted` 必须严格早于。 |

`Spec` 允许停留在原状态。只对 `Drive` 施加弱公平性，要求持续可用的投递动作最终有一步执行。有限的领取次数和单向阶段使投递路径没有无限的非停留循环。用户可以不重启，成员可以不汇报。`CHECK_DEADLOCK FALSE` 允许已结束或停机状态静止，用单独的时序性质检测应当继续却没有进展的行为。没有假设固定完成时限。

## TLC 参考运行

使用 TLA+ 工具 v1.8.0，TLC2 `2026.12.16.022133 (rev: 7c00e6c)`，Java 21。脚本校验 JAR 摘要，单线程广度优先搜索，`-seed 42 -fp 0`。时间含每组单独启动 JVM。搜索到安全性反例就停止，剩余队列不代表已经穷举。没有按深度截断。

| 配置 | 检查结果 | 生成 / 不同状态 | 队列剩余 | 深度 | 毫秒 |
| --- | --- | ---: | ---: | ---: | ---: |
| [Split](Split.cfg) | 人为拆分领取，`PerQueue` 失败 | 51 / 42 | 20 | 5 | 602 |
| [Current](Current.cfg) | 原子领取，允许同次运行恢复。类型、每轮互斥、终态、两个进展性质通过 | 283 / 221 | 0 | 11 | 725 |
| [QueuedOnly](QueuedOnly.cfg) | 假设不在活跃写入间回收，允许崩溃恢复。另加 `OncePerRun` 通过 | 228 / 184 | 0 | 11 | 685 |
| [Crash](Crash.cfg) | 只看跨重启，`OnceEver` 失败 | 122 / 112 | 15 | 9 | 551 |
| [Overlap](Overlap.cfg) | 禁止崩溃，`OncePerRun` 失败 | 69 / 61 | 19 | 7 | 667 |
| [EqualTime](EqualTime.cfg) | 重启时间等于创建时间，`RecoveredProgress` 失败 | 110 / 94 | 0 | 11 | 476 |

`Current` 未检查两条更强的唯一写入保证。`QueuedOnly` 只做假设对照，不能说明任何具体实现已安全，也不能据此关闭所有未确认重试。TLC 只对列出的状态、动作和参数搜索，不能证明 TypeScript、SQLite 或 PTY 的全部行为。

## 反例如何回到测试

1. **人为拆分领取**。`ReadQueued(1) → ReadQueued(2) → Claim(1) → Claim(2)`。同一轮成功两次。恢复原子领取后此路径消失。这个反例只用于验证模型。
2. **确认前退出**。`Claim(1) → Begin(1) → Write(1) → Crash → ManualStart → Claim(2) → Begin(2) → Write(2)`。[真实 PTY 实验](../../../tests/server/dispatch-delivery-crash.test.ts)在确认前暂停，确认旧进程收到一份后才强制退出。`crash-write.json` 记录了重启后再收到一份。
3. **同一运行重复**。`Claim(1) → Begin(1) → LiveRecovery → Write(1) → Begin(2) → Write(2)`。[可控测试](../../../tests/unit/dispatch-delivery-order.test.ts)产生 `overlap-witness.json`，旧回调甚至可以先确认新领取的行。[真实 HTTP 实验](../../../tests/server/dispatch-delivery-overlap.test.ts)独立核对同一运行、SQL 变化和收件数量。
4. **相同毫秒**。`Claim(1) → Begin(1) → Crash → ManualStart → Stuttering`。在这次恢复后可以永远没有动作。[可控测试](../../../tests/unit/dispatch-delivery-order.test.ts)将实际扫描参数设为创建时间，`equal-time.json` 显示该次未重投。再用晚 1 毫秒的参数可恢复。有限测试不能观察无限停留，也未观察到真实冷启动恰在同一毫秒导致永久卡住。[历史验证](../2026-11-14-test-value-and-speed.md#queued-replay-boundary-exposed-by-core-validation)解释了为何保留严格边界。

`--compare` 对照上述后三条路径的共同事件顺序。脚本把回队折叠进相应恢复动作，另核对确认和收件属于哪次尝试。`Stuttering` 没有对应的有限事件。真实 HTTP 组另行比较可见 SQL 转换与收件数量，不推断内部回调的精确顺序。

[事件检查器](../../../tests/helpers/dispatch-experiment/trace.ts)独立于业务逻辑。它额外要求同一运行不能无故收回活跃写入，旧尝试不能替新尝试确认。`invalid-requeue`、`invalid-write`、`invalid-stamp` 对应上述第三条反例的三个观察点。`unknown` 代表账本无法确认上次输入的结果，接收端抓到一份也不会帮 SQLite 补上确认。

额外负向校验只在临时副本执行。去掉 `Begin` 的状态条件会使 `Claim → Close → Begin` 违反终态。在首次明确失败后禁止原运行再次领取，`Claim → Begin → FailBeforeWrite → Stuttering` 会违反 `RetryProgress`。删除轨迹最后一次写入也会令对照脚本失败。
