# 文档总览

按"是否仍在指导开发"分区：活文档留在本文档树下，已过时的设计稿、一次性产物与历史报告统一收进
[`archive/`](archive/)，只读不改。

| 分区 | 内容 | 维护状态 |
|---|---|---|
| [`guides/`](guides/) | 使用手册、配置 Schema、值引擎规则、二进制预览格式 | **活文档**，随代码同步更新 |
| [`adr/`](adr/) | 0001–0020：分层、ID 空间、纯函数曲线、模板 DAG（已被 0020 取代）、事件编排、API 角色、配置编辑器、报文日志、虚拟线程、CI、目录与分层收敛、单一值定义与 wafer 周期等决策 | 决策记录，已接受的不再修改 |
| [`reports/`](reports/) | 发版说明 `release-notes-*.md` 与最近一次全量评审 | 发版说明由发版流水线按**固定路径**读取（`docs/reports/release-notes-<版本>.md`），不要移动或改名 |
| [`examples/`](examples/) | `sml/`（39 个主机/设备侧 SML 报文样例）、`config-v7-example.json` | 示例素材，供手动发送与配置编写参考 |
| [`reference/`](reference/) | SEMI E4/E5/E30/E37 中文整理、项目对照表；`pdf/` 为付费标准原文（不入库） | 参考资料 |
| [`archive/`](archive/) | 已过时的设计稿、一次性 QA 产物、历史评审与里程碑验收 | **归档**，只读不改，新结论写进对应活文档 |
| [`../secs-simulator-service/scripts/openapi.yaml`](../secs-simulator-service/scripts/openapi.yaml) | HTTP API 机器可读契约（OpenAPI 3.0.3），由 `secs-simulator-service/scripts/check-openapi.py` 校验重复键、$ref、path 操作、path 清单快照与注册前缀覆盖 | 契约，改接口必须同步（快照用 `--snapshot` 再生成） |

## guides

- [使用手册](guides/user-guide.md) — 界面操作、会话管理、报文、曲线、报告
- [配置格式 Schema v7](guides/schema-v7.md) — 当前配置格式（三类数据 / 值定义 / wafer 周期 / 事件与报告）；不兼容 v6 及更早
- [数据值变化机制与规则](guides/svid-value-model.md) — 值定义 / 周期时钟 / 出口一致性与「设定」层
- [二进制曲线预览格式（SCSP v1）](guides/preview-binary.md) — `GET /api/v1/preview.bin` 的字节布局

## adr

决策清单见 [README 的 ADR 列表](../README.md#文档)。

## reports

- [全量评审 2026-12-03](reports/full-review-2026-12-03.md) — 基线 3.5.3/3.5.4：全仓质量复核、测试有效性与发布链路
- [3.6.1 发布说明](reports/release-notes-3.6.1.md) — 缺陷修复版：UI 全量评审的 2 条 P0、13 条 P1 与 P2 backlog 全部修复，加载/错误态、粘性操作列、图标与键盘可达性补齐
- [3.6.0 发布说明](reports/release-notes-3.6.0.md) — 功能版：事件流断线回放、运行指标、批量动作端点、区域分组落库、运行时临时改动、schema 迁移框架
- [3.5.5 发布说明](reports/release-notes-3.5.5.md) — 补发版：修掉两个只在 CI 上暴露的门禁用例，产物内容与 3.5.4 一致
- [3.5.4 发布说明](reports/release-notes-3.5.4.md) — 缺陷修复版：全量评审 P0/P1 落地、发版改由 GitHub Actions 产出 Windows 与 Linux 两种包
- [3.5.3 发布说明](reports/release-notes-3.5.3.md) — 缺陷修复版：全量评审的 P0/P1 全部修复，CI 注解清零
- [3.5.2 发布说明](reports/release-notes-3.5.2.md) — 缺陷修复版：值来源校验收口、分段保存与心跳锁一致、P0 专项测试与门禁自证
- [3.5.1 发布说明](reports/release-notes-3.5.1.md) — 缺陷修复版：并发与一致性加固、S2F15 乐观锁、SSE 载荷校验、E2E/native 门禁补齐
- [3.5.0 发布说明](reports/release-notes-3.5.0.md) — 质量版：命令面板跳转修正、配置草稿合并、批量同步逐台回报、首屏 562 kB → 264 kB
- [3.4.0 发布说明](reports/release-notes-3.4.0.md) — 功能版：配置区分段保存、三个页签改名、结构改动不再要求先停设备
- [3.3.0 发布说明](reports/release-notes-3.3.0.md) — 功能版：批量新建设备改为一台一份配置、CI 恢复绿、界面文案门禁清零
- [3.2.0 发布说明](reports/release-notes-3.2.0.md) — 功能版：说明文字全量悬浮化、新建设备弹框批量模式、新建主机「立即连接」开关
- [3.1.0 发布说明](reports/release-notes-3.1.0.md) — 功能版：一台主机并发多份 S1F3 采集计划、桌面版可用性修复与打包冒烟门禁
- [3.0.1 发布说明](reports/release-notes-3.0.1.md) — 缺陷修复版：Trace 重连停发、重载失败丢运行态编辑、界面轮询与导入假成功
- [3.0.0 发布说明](reports/release-notes-3.0.0.md) — 领域模型重构：配置/运行态入 SQLite、断开不再删除、事件计划执行器与台账、主机域独立
- [2.0.1 发布说明](reports/release-notes-2.0.1.md) — 缺陷修复版：HSMS 选中状态、事件编排、Trace 末尾帧、预览上限
- [2.0.0 发布说明](reports/release-notes-2.0.0.md) — 面向使用者的下载、安装、能力与升级说明

## examples

- `examples/sml/equip/` — 设备侧报文样例（S1F1、S1F13、S5F1、S6F11、S10F1 等）
- `examples/sml/host/` — 主机侧报文样例（S1F3、S2F33、S2F35、S10F2 等）
- `examples/config-v7-example.json` — 一份可直接编译的完整配置示例

用于「手动发送 SML」或编写新设备配置时参考；运行时**不会**读取这些文件。

## reference

- [标准参考资料索引](reference/README.md) — E4 / E5 / E30 / E37 中文整理与项目对照
- `reference/pdf/` — SEMI 付费标准 PDF，因版权不入库（本地保留）

## archive

历史材料，只作追溯用——里面的行号、类名、脚本名都停留在当时的状态，**不要照着改今天的代码**。

| 子目录 | 内容 |
|---|---|
| [`archive/reports/`](archive/reports/) | 里程碑验收（M0–M9）、2026-10/11 的全量审计与代码评审、实机测试、结构收敛验收、未完成清单、后续升级计划 |
| [`archive/design/`](archive/design/) | 2026-11 的设计稿与实施计划（整体重构、计划生命周期、配置分段生效、3.0 待办） |
| [`archive/qa/`](archive/qa/) | 2026-11-18 的一次性界面 QA 产物（按钮遍历脚本、报告、截图） |
| [`archive/research/`](archive/research/) | 2026-11-24 八维度代码评审的研究中间件（分维度报告、证据 JSON、修复日志、门禁原始日志） |
