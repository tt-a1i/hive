# Hive

维护桌面端，移动端暂停维护。已授权检查通过后合并的 PR，处理反馈、复验最新提交并核实合并结果，无需重复请示。明确留审的草稿保持草稿。

## 容易误判的约束

- 修改派单、提示或恢复前读[协作协议](docs/superpowers/specs/2026-09-05-task-collaboration.md)和[术语](CONTEXT.md)。禁止跨 workspace 通信、凭静默推断完成或在 runtime 重启后自动拉起成员。
- 在 Hive PTY 中只用 `team` 编排，禁用宿主子代理。Worker 遇阻用 `team ask`，默认等待。仅在结束责任时用 `team report`。有新输入先读完整消息，再提交实际确认的 `--seen`。不得输出成员 token。
- SQLite 迁移统一放在 `src/server/sqlite-schema.ts`，用旧库验证升级，禁止丢弃历史数据。
- Remote 改动先读[设计决策](docs/design-decisions.md)和[远程访问](docs/remote-access.md)。新设备只能在桌面审批，远程端可关闭但不能开启 Remote。

## 验证

- 桌面测试只用 `pnpm test <文件...>`，禁止裸跑 Vitest，以免污染用户数据。服务端、CLI 和集成测试涉及 PTY 或 SQLite 时用真实实例。新增启动后端的 Web 测试加入 `vitest.config.ts` 的 `runtimeWebTests`。
- 默认跑相关测试。大范围共享逻辑、协议或安全边界改动、数据库迁移和稳定大版本跑全量 `pnpm test`。终端输入用 `pnpm test:terminal-input`，文档用 `node scripts/check-doc-links.mjs`。
- [四人审查](docs/agents/milestone-review.md)仅用于稳定大版本验收、核心协议或 Schema 架构重构、用户明确要求的深度互审。其他检查见[贡献指南](CONTRIBUTING.md)和[发版手册](docs/release.md)。
