# 文档总览

只保留仍在指导开发与使用的文档；一次性产物与历史报告不再入库，需要追溯请看 git 历史。

| 分区 | 内容 | 维护状态 |
|---|---|---|
| [`guides/`](guides/) | 使用手册、配置 Schema v7、值变化规则、二进制预览格式 | **活文档**，随代码同步更新 |
| [`adr/`](adr/) | 0001–0024 决策记录（分层、ID 空间、纯函数曲线、模板 DAG、SQLite 配置库、单一值定义、来源收窄与跨站写防护、远程更新检查、用户名声明与编辑占用、桌面端一键安装等） | 决策记录，已接受的不再修改 |
| [`reports/`](reports/) | 发版说明 `release-notes-*.md` | 由发版流水线按**固定路径**读取（`docs/reports/release-notes-<版本>.md`），不要移动或改名 |
| [`examples/`](examples/) | 主机/设备侧 SML 报文样例、完整配置示例 | 示例素材，运行时**不会**读取 |
| [`reference/`](reference/) | SEMI E4/E5/E30/E37 中文整理与项目对照；`pdf/` 为付费标准原文（不入库） | 参考资料 |
| [`../secs-simulator-service/scripts/openapi.yaml`](../secs-simulator-service/scripts/openapi.yaml) | HTTP API 机器可读契约（OpenAPI 3.0.3） | **唯一权威**，改接口必须同步；快照用 `check-openapi.py --snapshot` 再生成 |

## guides

- [使用手册](guides/user-guide.md) — 界面操作、会话管理、报文、曲线、报告
- [配置格式 Schema v7](guides/schema-v7.md) — 当前配置格式（三类数据 / 值定义 / wafer 周期 / 事件与报告）；不兼容 v6 及更早
- [数据值变化机制与规则](guides/svid-value-model.md) — 值定义 / 周期时钟 / 出口一致性与「设定」层
- [二进制曲线预览格式（SCSP v1）](guides/preview-binary.md) — `GET /api/v1/preview.bin` 的字节布局

## adr

按编号顺序阅读，文件名即编号与主题。与日常改动关系最紧的几篇：

- [0003 曲线是纯函数](adr/0003-pure-curves.md) · [0004 模板图](adr/0004-template-dag.md) — 改值引擎前必读
- [0017 SQLite 配置库](adr/0017-sqlite-config-store.md) — `config.db` / `runtime.db` 的边界
- [0018 内网全放行](adr/0018-intranet-open-access.md) · [0019 会话不自动启动](adr/0019-no-auto-start-sessions.md) — 运行与访问控制
- [0020 单一值定义](adr/0020-single-source-value-model.md) — 取代 0004 的模板 DAG 表述
- [0021 来源收窄与跨站写防护](adr/0021-origin-and-cross-site-guard.md) — 修订 0018 的跨域全放行；现行 CORS / 403 语义
- [0022 远程更新检查](adr/0022-remote-update-check.md) — 更新源固定 GitHub Releases；后端代理、缓存与「只提示不代装」边界
- [0023 用户名声明与编辑占用](adr/0023-declared-actor-and-editing-hint.md) — 审计里记谁、操作时看得见别人在改；不做鉴权、占用不是锁
- [0024 桌面端一键安装](adr/0024-desktop-one-click-install.md) — 后端代下载、壳复核后才启动安装程序；不静默安装、无签名校验的取舍写明

## reports

发版说明，新版本在前；Release 正文取自对应文件。

- [3.9.0](reports/release-notes-3.9.0.md) — 评审修复与体验优化版：压测真实计数、保存链路统一、session 超时/Trace 热生效不断链、窄屏与不可达态修正、静态 gzip 与轮询降频、27 项评审项全量闭环
- [3.8.1](reports/release-notes-3.8.1.md) — 测试修复版：真实后端 E2E 同步 3.8.0 顶栏改版、SECS-I 测试双视角事件等待竞态；无产品功能/接口/数据库变更
- [3.8.0](reports/release-notes-3.8.0.md) — 功能版：远程更新检查与桌面一键安装、首次体验/配置生效/连接诊断/协作提示；并入 3.7.1 未发布的修复（新增设备/主机不自动启停、安全头、版本/契约/文档门禁、覆盖率护栏）
- [3.7.0](reports/release-notes-3.7.0.md) — 功能版：SECS-I over TCP 会话、主机协议设置、按对象回读磁盘报文历史；工程质量治理
- [3.6.2](reports/release-notes-3.6.2.md) — 桌面体验：应用图标统一、顶栏显示项目名、托盘直达日志/数据目录；文档精简
- [3.6.1](reports/release-notes-3.6.1.md) — 缺陷修复版：UI 全量评审的 2 条 P0、13 条 P1 与 P2 backlog 全部修复
- [3.6.0](reports/release-notes-3.6.0.md) · [3.5.5](reports/release-notes-3.5.5.md) · [3.5.4](reports/release-notes-3.5.4.md) · [3.5.3](reports/release-notes-3.5.3.md)
- 更早：[3.5.2](reports/release-notes-3.5.2.md) · [3.5.1](reports/release-notes-3.5.1.md) · [3.5.0](reports/release-notes-3.5.0.md) · [3.4.0](reports/release-notes-3.4.0.md) · [3.3.0](reports/release-notes-3.3.0.md) · [3.2.0](reports/release-notes-3.2.0.md) · [3.1.0](reports/release-notes-3.1.0.md) · [3.0.1](reports/release-notes-3.0.1.md) · [3.0.0](reports/release-notes-3.0.0.md) · [2.0.1](reports/release-notes-2.0.1.md) · [2.0.0](reports/release-notes-2.0.0.md)

## examples

- `examples/sml/equip/` — 设备侧报文样例（S1F1、S1F13、S5F1、S6F11、S10F1 等）
- `examples/sml/host/` — 主机侧报文样例（S1F3、S2F33、S2F35、S10F2 等）
- `examples/config-v7-example.json` — 一份可直接编译的完整配置示例

用于「手动发送 SML」或编写新设备配置时参考。

## reference

- [标准参考资料索引](reference/README.md) — E4 / E5 / E30 / E37 中文整理与项目对照
- `reference/pdf/` — SEMI 付费标准 PDF，因版权不入库（本地保留）
