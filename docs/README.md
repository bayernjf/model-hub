# model-hub 文档索引

> 本目录是 `model-hub` 的长期文档入口。当前状态与活跃待办以 [`../handoff.md`](../handoff.md) 为准。
> 全局文档规范：[`../../bayjf/docs/DOC-CONVENTION.md`](../../bayjf/docs/DOC-CONVENTION.md)。

## 先读

- [`../README.md`](../README.md)：项目门面与快速开始。
- [`../handoff.md`](../handoff.md)：当前状态 + 唯一活跃待办。
- [`../AGENTS.md`](../AGENTS.md)：AI 工程约束与验证命令。

## 顶层文档

| 文档 | 标题 |
|---|---|
| [`10-usage-metering.md`](10-usage-metering.md) | Usage 计量与成本可观测性设计（草案：调用明细、问答汇总、产品归因、看板） |
| [`20-unified-identity.md`](20-unified-identity.md) | 统一身份（真 SSO）：中心会话 + 授权码 + 产品本地会话；users/orgs/memberships/sessions/auth_codes；org 隔离 |
| [`21-product-sso-integration.md`](21-product-sso-integration.md) | 产品侧接入统一身份的落地指南：分工、三种形态、kit 用法、错误码、已验证清单 |
| [`22-acceptance-2026-12-07.md`](22-acceptance-2026-12-07.md) | 验收报告：服务/管理台/网关/身份的实测口径、6 项脏数据问题、对外交付缺口 |
| [`23-tier0-unification.md`](23-tier0-unification.md) | Tier 0 统一接入规范：依赖形态（npm/Python）+ 身份接入三种形态 + 逐产品状态表与施工顺序 |
| [`24-usage-integrity-2026-12-07.md`](24-usage-integrity-2026-12-07.md) | Usage 完整性实测：auriga 联调，成功路径 1:1 通过，4 项缺口与修复建议 |
| [`backup-restore.md`](backup-restore.md) | 备份与恢复（model-hub） |
| [`billing-model.md`](billing-model.md) | 账单口径（metering → billing） |
| [`cost-governance.md`](cost-governance.md) | 成本治理（Cost Governance，PRD F6 / M5） |
| [`knowledge-api.md`](knowledge-api.md) | Knowledge Base API (F3 / M3) |
| [`model-management.md`](model-management.md) | 模型管理与激活（model-hub 控制面说明） |
| [`provider-key-rotation.md`](provider-key-rotation.md) | 多 API Key 轮换（同厂商多套餐）技术设计 |
| [`ui-ux-review-2026-12-01.md`](ui-ux-review-2026-12-01.md) | model-hub UI/UX 评审（2026-12-01） |
| [`25-tier0-sso-runtime-2026-12-07.md`](25-tier0-sso-runtime-2026-12-07.md) | Tier 0 三家产品的运行时 SSO 验收（2026-12-07） |
| [`video-integration.md`](video-integration.md) | model-hub 视频模型接入参考（Agnes Video 2.5 Flash） |
| [`voice-integration.md`](voice-integration.md) | model-hub 语音模型接入参考（火山方舟 Agent Plan） |

## 子目录

| 目录 | 说明 |
|---|---|
| [`reviews/`](reviews/) | 子目录；共 1 个 Markdown 文件 |
