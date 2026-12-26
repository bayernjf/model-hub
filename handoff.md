# Handoff — model-hub

## 待办登记（标准）

> 本段是本产品唯一活跃待办入口；详细背景见下方原有章节。完成一项改 `[x]`，并在“最近变更 / Recently shipped”留证据。
> 最近同步：2026-12-24

> blocker scope: prod —— MH-02 挡对外/上生产，本地核心模型网关不依赖；其余条目 scope 见下方分层说明。

<!-- tier0:todos v1 -->
| id | title | status | priority | owner | next | evidence | updated |
|---|---|---|---|---|---|---|---|
| MH-01 | pricing 真实单价 | done | p1 | self | 已完成（2026-10-29，火山引擎公开价，commit `37625b2`） | `37625b2` | 2026-11-27 |
| MH-02 | 视频 L2 per-provider 方言适配 | blocked | p1 | self | 提交 body 方言已适配（create_body/seconds_field/omit_duration）；Agnes 真实生成复测仍被 `video_queue_full` 阻塞（2026-11-27 复测：HTTP 503，request id `20261127101227557086183qZZwj2Hl`，未计费）。待平台队列恢复后 deep 复测 | `docs/video-integration.md` | 2026-11-27 |
| MH-03 | W7-5 生产宿主机部署 | planned | p3 | self | 后置：按云服务器方案部署并跑 healthz + 备份；本地 MVP 不依赖 | `DEPLOYMENT.md` | 2026-12-03 |
| MH-04 | zeus Jev 专用决策模型注册 | done | p2 | self | Jev 已下线，zeus 决策后端改用 ark-code-latest 走 hub 主路径，原 Jev 注册无需进行 | `handoff.md` | 2026-11-27 |
| MH-05 | ASR WebSocket 探测能力 | done | p2 | self | 已完成（2026-11-19，commit `7338606`） | `apps/hub/src/connection-test.ts:395` | 2026-11-25 |
| MH-06 | Usage 上报统一接入 | done | p2 | self | 规格见 `docs/10-usage-metering.md`（拍板“一产品一 project”）；v1 读面随 MH-12 落地，问答汇总属 v1.5 | `docs/10-usage-metering.md` | 2026-12-06 |
| MH-07 | 管理面删除能力（token / assignment / usage） | done | p2 | self | token DELETE、assignment 单条 DELETE、usage 依赖计数 + purge；项目删除在 usage 未清时 409；commits `e018d31` / `e339ffc` / `b9cb40d`；全量 55 文件 / 513 项 + typecheck 全绿；**smoke-proj 已于 2026-12-06 清理完成**（5 assignments / 2 tokens / 6 usage / 1 product_access，项目 GET 404）；已推送 | `apps/hub/src/routes/admin/projects.ts` + `apps/hub/src/routes/admin/assignments.ts` + `apps/hub/src/repositories/projects.ts` | 2026-12-06 |
| MH-08 | project delete 的 identity FK 清理 | done | p2 | self | 已修（commits `ee038b6` / `70e918d`）：新建项目默认归 `default` org；project 删除事务级联删除 `product_access` / `service_credentials`；全量 55 文件 / 514 项 + typecheck/build 全绿；真实容器冒烟通过（临时项目 → product_access → DELETE 200 → GET 404）；已推送 | `apps/hub/src/repositories/projects.ts` + `apps/hub/test/projects-crud.test.ts` | 2026-12-06 |
| MH-09 | 拆分 agent-world / atlas project | done | p2 | self | hub 侧完成：新建 `agent-world`（`prj_5fc6ed22e720cc68a8671a7e44869127`）与 `atlas`（`prj_18ffbdc957812fadd8ad3beee7aa9bcb`），各复制 tier0-local 3 条 assignment，签发新 token 写入两仓 `.env`（0600）；两仓容器已 `--force-recreate`，env 与容器 token 一致，新 token 于 14:46 last_used（catalog 3 models）；首次真实调用后确认 usage 落到新 project；已推送 | 两仓 `.env` + hub admin API | 2026-12-06 |
| MH-10 | 统一身份 hub 侧（真 SSO） | done | p1 | self | 8 个 auth 端点（注册/登录/刷新/登出/会话等）+ 7 个管理面端点（users / orgs / 授权 / 停用）+ `/users` `/orgs` 页面；一次注册全产品通，企业按 org 授权写进 `aud`；migration 019-024；实机闭环（`aud=[]` → 授权 → `aud=["auriga"]` → 撤销 → 停用 403） | `apps/hub/src/routes/auth.ts` + `apps/hub/src/routes/admin/identity.ts` | 2026-12-06 |
| MH-11 | 产品侧接统一身份 | done | p1 | self | hub 侧自举已补齐（`/signin` + authorize 浏览器分流）+ 回调白名单可经 `PATCH /api/admin/projects/{id}` 登记（前端此前只能改库）；job-agent 已以第三个 provider 接入并用真实 provider 跑通授权码换身份；2026-12-07 agent-world SSO 端到端通过（signin 表单 → callback → `/api/auth/me` 200；Docker registry 修复 `a1351e05`；public/internal hub URL 拆分 `1bb5d9d6`，authorize 用 `127.0.0.1:8791`、exchange 用 `model-hub:8791`，无 host 改写）；commerce/atlas/loom 已同拆 public hub URL（`886230c` / `f078cc1` / `572fe88`）。**2026-12-24 复核收口**：产品 UI 登录入口已在各产品落地——atlas `frontend/src/pages/Login.tsx`（model-hub 按钮）、loom `frontend/app/[locale]/login/page.tsx`、commerce `ops-console/src/pages/login.astro`；job-agent 登录墙默认走 model-hub；实测 hub `/signin`、commerce `/login`、loom `/zh-CN/login` 均 200，commerce login 单测 9 passed。旧“未做产品 UI 登录页”记录已过期 | `docs/21-product-sso-integration.md`、`atlas/frontend/src/pages/Login.tsx`、`loom/frontend/app/[locale]/login/page.tsx`、`commerce/ops-console/src/pages/login.astro` | 2026-12-24 |
| MH-12 | usage 读面与供应商归因 | done | p2 | self | 投影补 `provider` slug（`PROJECTION_SCHEMA_VERSION` 触发 revision bump）+ `by_feature` 聚合 + `flushUsageReports()`；真实链路实测 `provider=ark-plan`（此前回退成 model 名，历史 642 行脏数据按文档不回填）；kit 新增 3 个导出符号，版本仍 0.4.0 | `apps/hub/src/projection.ts` + `apps/hub/test/costs.test.ts` | 2026-12-06 |
| MH-13 | model-kit 发布 npm 包 | done | p1 | self | `@bayjf/model-kit@0.5.0` 已发布到 npm（scope 由 `@model-hub` 改为 `@bayjf`：npm 上 `model-hub` 名字属他人）；仓库内 import / workspace / 文档同步改名；`RELEASING.md` 记录认证坑（`NPM_CONFIG_USERCONFIG` 指向沙箱 npmrc，`npm whoami` 报 E401 但 token 有效，发布须显式传 `--//registry.npmjs.org/:_authToken`）；token 为 bypass-2FA granular（2027-01 起被 npm 撤销，届时改 OTP 或 Trusted Publishing） | `packages/model-kit/package.json` + `RELEASING.md` | 2026-12-07 |
| MH-14 | usage 完整性 G1–G4 | done | p2 | self | G1 失败上报（4xx/5xx 原码、auriga 超时 499、传输层 0；请求未发出不记）、G2 `cached_tokens`、G3 `reasoning_tokens`、G4 `AURIGA_USAGE_FEATURE` 可配；auriga commit `808f764`，model-hub `ea7967a`；实跑 rowid 713–716；报告称 auriga 714/80，本次复跑 usage/kit-adapter 31 项全过 | `docs/24-usage-integrity-2026-12-07.md` §九 + auriga `docs/2026-12-07-usage-integrity.md` | 2026-12-07 |
| MH-15 | feature 白名单 + protocol 拦截 | done | p2 | self | `feature` 改为 `USAGE_FEATURES` 白名单（含当前 surfaces，排除 `pricing-verify` / `m3a*` / `e2e-business-simulation` 等临时值），contract 与 fixture 同步；provider 写入只接受 `openai-compatible`，`anthropic` / `gemini` 返回 400；全量 57 文件 / 538 项 + typecheck/build 全绿；未 push | `apps/hub/src/reporting-schemas.ts` + `apps/hub/src/validation.ts` + `contracts/schemas/usage-request.json` | 2026-12-07 |
| MH-16 | Agnes 文本模型接入（agnes-3.0-flash） | open | p2 | self | hub 侧已配好：provider `Agnes`（`prov_ef9a80d0…`，`https://apihub.agnes-ai.com/v1`）下 文本模型 `agnes-3.0-flash`（`mdl_9fb47cd4…`，text，pricing 0，enabled），auriga 项目别名 `agnes-flash`（primary）。**2026-12-10 15:37 实测已可用**：经 Clash `节点选择=自动选择`（🇯🇵 日本-中转 01）+ `~/.auriga/proxy/proxy-shim.mjs`，10 次 GET 9 成、5 次 POST 4 成（失败为 TLS RST，非 4xx）；`auriga -p` 返回 ok；`T0-M1` 真跑用该模型 3 轮完成、`exitCode 0`。**限制**：免费档有速率上限——不限速时跑到第 16 轮被 `429 You’ve reached the API rate limit for free users` 打断；shim 已加 429 退避（`AURIGA_429_ATTEMPTS`/`AURIGA_429_WAIT_MS`）与客户端限速（`AURIGA_MIN_INTERVAL_MS`，M1 用 2500ms）。**定位**：仍按 owner 2026-12-10 决定作备用档，Ark 恢复后切回；`agnes-local` 中继别名已撤、Relay provider 已 disable，勿用 | `apps/hub` admin API + `~/.auriga/proxy/proxy-shim.mjs` | 2026-12-10 |
| MH-17 | 控制台没有标签图标，且 public/ 从未进过镜像 | done | p2 | self | **已完成 2026-12-15 22:2x**：`/favicon.svg`、`/favicon.ico` 在 8791 上都是 404。两层原因叠在一起：一是 `apps/hub/web` 根本没有 `public/` 目录，ConsoleLayout 的 head 只有 charset/viewport/title；二是 Dockerfile 的注释明写「no public/ assets today」，只 COPY 了 config / tsconfig / src——所以就算加了资源也进不了镜像。`web-guard.ts` 的 `/favicon` 白名单因此一直在守一个不存在的东西。修法：新增 `web/public/favicon.svg`（深底 + data-cyan 菱形，与侧边栏 `◆` 同一个符号），ConsoleLayout / login / signin 三处 head 补 link，Dockerfile 加一行 `COPY apps/hub/web/public` 并改掉那句注释。需 `docker compose build` 后生效 | `apps/hub/web/public/favicon.svg`、`apps/hub/web/src/layouts/ConsoleLayout.astro`、`Dockerfile` | 2026-12-15 |
<!-- /tier0:todos -->

> 2026-12-03 blocker 分层：`MH-02` = `prod`（Agnes 视频真实生成复测，挡对外/上生产；本地核心模型网关不依赖）。`MH-03` 为 planned 后置。跨 Tier 汇总见 `bayjf/docs/TIER-BLOCKERS.md`。

ASR 探测实现见 `probeAsrWs`（`apps/hub/src/connection-test.ts:395`），测试 `apps/hub/test/connection-test.test.ts`；2026-11-25 复核已合入 dev/main。

> **2026-11-27 补登：Agnes 视频 deep 复测仍被平台队列阻塞。**
> - 触发 `POST /api/admin/models/mdl_d16587c46284827a3d629e296a045755/test?deep=true`，返回 `ok:false`、`server_error`、`video_queue_full`（HTTP 503，request id `20261127101227557086183qZZwj2Hl`，未计费）。
> - 提交 body 方言此前已适配（`create_body` 用 `seconds/mode/size`、`omit_duration`），本次仅确认队列状态；MH-02 维持 blocked，待平台恢复后 deep 复测。

> **2026-11-25 补登：ASR WebSocket 探测已完成**（`probeAsrWs`，commit `7338606`，已合入 dev/main）；同轮 TTS probe 方言适配（`probeTts`，commit `6e2bb25`）亦已完成，下方「开放点」对应两条已标注为已落地。本轮只做待办对账，未改代码、未 push。

> **2026-11-13 补登：创建 loom 项目并分配 ark-code-latest（首次真正给 loom 供模）。**
>
> - 创建 `slug=loom` 项目（`prj_5c138bc4b8cb3847d1c2cfc3da005367`，enabled）。
> - 分配 `ark-code-latest`（`mdl_6008b68bfbe5719f61d401af9262be45`，alias=`content`、role=primary、text，无日预算）。
> - 签发 loom 项目 token（只显示一次，末四位 `60bf`），已配入 loom `infra/.env` 的 `MODEL_HUB_TOKEN`（gitignored）。
> - 投影实测：loom token 拉 `GET /pub/v1/models` 返回 revision=44、1 模型（ark-code-latest，base_url `…/api/plan/v3`）；loom 侧 `projection synced: revision=44 models=1`。
> - 用途：loom 的 `CONTENT-BASE`（commerce-os 链路）与 `ARTICLE-GEN`（growth-agent 链路）两场景 text 模态均解析到 ark-code-latest，替代原 agnes 兜底。

> **2026-11-06 补登：dev → main 已于 2026-11-05 经 PR #14 合并（合并前 CI 全绿）；实测 origin/main 与 origin/dev 内容完全一致（git diff 为空）。**

本文件记录 M7 收尾的工程进展；设计事实仍以 bayjf `docs/tier0/` 文档为准。


## 2026-12-07 身份链路首次真实跑通

身份面此前只有端点与点对点验证，`users` 表为 0 行：没有任何账号真正注册过。
今天用真实请求跑了一遍，结论是链路可用，不需要改代码。

- `POST /pub/v1/auth/register`（personal）→ 201，建 `usr_0798655e…` 与 `personal-b603b5a9` org，
  返回的 access token 里 `aud` 已含全部 7 个产品（个人桶自动全开，符合既定口径）。
- `POST /pub/v1/auth/login` → 200；`GET /pub/v1/whoami` 返回 user / org / memberships（role=owner）/ aud。
- 留下的测试账号：`e2e@model-hub.local`（personal）。密码不入文档，存在本地；
  它的用途是每次升级后回归身份端点，**不要删除**。
- 未验证：企业注册 → `aud=[]` → 授权 → 重新登录拿到 `aud=["auriga"]` 这一段是此前会话做的，
  这次没有复跑；浏览器 PKCE 回环（`auriga auth login`）也未跑，需要人工点授权页。

## 2026-12-07 可用面验收

对着活容器（`127.0.0.1:8791`，healthy）核了一遍「能不能当产品用」。数据来自
`/data/model-hub.db` 只读查询与端点实测，不是文档转述。

**服务面**：`/healthz` 200（`{"status":"ok","service":"model-hub"}`）；`/login` 200；
`/signin` 200（用户 SSO 页）；`/portal` 未登录 302。

**模型网关（正在被真实使用）**：24 小时 46 次调用 / 303,649 tokens，全部来自
`auriga`，模型 `ark-code-latest`，`billing_source=builtin`；`usage_events` 累计 700 行。

**身份面**：6 个入口逐个打过，返回都符合"端点活、只是缺参数"：

| 入口 | 无参响应 |
|---|---|
| `POST /pub/v1/auth/register` | 400 |
| `POST /pub/v1/auth/login` | 401 `invalid_credentials` |
| `GET /auth/authorize` | 400 |
| `POST /pub/v1/auth/token` | 401 |
| `POST /pub/v1/auth/refresh` | 400 |
| `GET /pub/v1/whoami` | 401 |

注意路径是 `/pub/v1/auth/*`，不是 `/api/auth/*`；`app.ts` 同时挂了 `/auth/*` 浏览器分流，
所以 curl 直接打 `/api/auth/*` 会 404。

**库内计数**：1 user（`e2e@model-hub.local`）、2 org、1 membership、7 sessions、
3 auth_codes、12 product_access、10 token、7 project。

**产品面**：7 个 project 齐全（zeus / job-agent / tier0-local / loom / auriga /
agent-world / atlas），回调白名单只登记了 3 个（job-agent、loom、auriga），其余 4 个 null。

**结论分两层**：

- **本地自用：可交付。** 模型网关 + 身份中心都能跑，多产品共用 provider/assignment/token
  已经工作，SSO 授权码链路有真实痕迹（3 条 auth_code、7 个 session）。
- **对外产品：还不行。** 没有公网部署（`MH-03` 仍 planned，只绑 `127.0.0.1`）；真实用户
  只有 1 个，注册/找回/多用户隔离没被第二个人验证过；产品侧身份只有 auriga（CLI）和
  job-agent（Tier 1）接了代码，commerce / agent-world / loom 只有白名单没有接入。

## 当前状态

Tier 0 模型枢纽本地闭环，能力面为模型网关 + 统一身份 + 用量账本三块。blocker 仍为 `MH-02`（视频 L2 方言复测，prod）；planned 为 `MH-03`（生产部署）；`MH-11`（产品侧接 SSO）进行中：hub 侧自举与回调白名单登记已完成，job-agent 为第二个接入产品。`MH-06` / `MH-10` / `MH-12` 已于 2026-12-06 交付并推送；`MH-13` 于 2026-12-07 交付——`@bayjf/model-kit@0.5.0` 已上 npm，Tier 0 各产品统一依赖形态（`file:` / vendor tgz / git commit → npm）成为可能，尚未逐个改；`MH-14`（usage 完整性 G1–G4）同日闭环。2026-12-07 追加可用面验收：本地自用可交付，对外产品还差公网部署与多产品身份接入（详见上一节）。

## 文档地图

- 文档入口：`docs/README.md`。
- 待办入口：本文件 `## 待办登记（标准）`。

## 归档惯例

- 最近 5 条变更保留在本文件；更早记录滚入 `docs/handoff-archive-YYYY-MM-DD.md`。
- 归档文件冻结只读，不再追加新决策。

## 2026-12-07 用量完整性 G1–G4 闭环

- G1 失败上报：`reportSuccess` / `reportFailure` 拆分；provider 4xx/5xx 记原状态码，auriga 自身超时 499，DNS/连接层失败 0；请求没发出不记（无 token 可记，记 0 是噪声）。
- G2/G3：解析 `prompt_tokens_details.cached_tokens` 与 `completion_tokens_details.reasoning_tokens`；`ark-code-latest` 实测两者都有值（rowid 713–716）。
- G4：`AURIGA_USAGE_FEATURE` 可配，eval 子进程自动传 `eval`；`chat` 与 `dream` 两值实测落库。
- 证据：auriga `808f764`（12 文件，+372/−47）；model-hub `ea7967a`（报告 §九）。报告称 auriga tsc 0 / 714 passed（80 files）；本次只复跑 `usage` + `kit-adapter` 31 项，全过。
- **口径更正**：`/costs` 无窗口累计为 711 次调用（input 543,528 / output 332,682 / cache 29,611 / reasoning 1,068 / 1,923,914 micros）；2026-12-06 UTC 单日窗口为 57 次。此前汇报里的“当日 710 次”是累计口径，不是单日。
- **工作区状态**：auriga 另有未提交的 hooks 改动（`src/cli.ts`、`src/host/{runtime,acp/server}.ts`、`src/loop/loop.ts`、`src/tools/executor.ts`、`src/host/hooks/`、`tests/hooks.test.ts`），不属于 `808f764`；未动。

## 2026-12-07 feature 白名单与 protocol 拦截

- `UsageReportSchema.feature` 从 `min(1).max(64)` 改为 `z.enum(USAGE_FEATURES)`；白名单覆盖当前 surfaces（`chat`、`embed`、`textgen`、`vision`、`decision:choice`、`cli.chat` 等），排除 `pricing-verify` / `m3a1-proof` / `m3a2-proof` / `e2e-business-simulation` 等临时值。`contracts/schemas/usage-request.json` 与 fixture 同步。
- Provider 写入只接受 `openai-compatible`；`anthropic` / `gemini` 仍在 `PROTOCOLS` 词汇表里，但会在 `validateProviderCreate/Update` 直接 400，避免“配置成功、调用全挂”。
- 验证：`typecheck` + 57 文件 / 538 项 + `build` 全绿；contract fixture 已改为 `cli.chat`。活容器重建后实测：`POST /api/admin/providers` 的 `protocol=anthropic` 返回 400；`POST /pub/v1/usage` 的 `feature=pricing-verify` 返回 400。**未 push**。

## 2026-12-06 管理面删除能力（P1）

- token：`DELETE /api/admin/projects/tokens/:tokenId`（owner-only），返回被删 token 的 view（不含明文），审计 `project.delete_token`。
- assignment：`DELETE /api/admin/assignments/:id`（owner-only），审计 `assignment.delete` 并 bump catalog revision。
- project：`dependentCounts` 加 `usage_events`；有 usage 时删除返回 409 并提示先 purge；新增 `DELETE /api/admin/projects/:id/usage`（owner-only，审计 `project.purge_usage`，返回删除条数）。
- 验证：typecheck + 55 文件 / 513 项全绿；commits `e018d31` / `e339ffc` / `b9cb40d`。
- 2026-12-06 清理实跑：smoke-proj（`prj_6cc0aed63d47127835aa8d8ae3b2ab99`）删除 5 assignments、2 tokens、purge 6 usage；首次 project DELETE 因残留 `product_access` 行触发 FK 500，直接 SQL 删除该行后 project DELETE 200、GET 404。
- MH-08 已修（commits `ee038b6` / `70e918d`）：新建项目默认归 `default` org（否则 `org_id` NULL 会脱离租户归因）；project 删除事务级联删除 `product_access` / `service_credentials`，不再因残留授权行触发 FK 500。全量 55 文件 / 514 项 + typecheck/build 全绿；真实容器冒烟通过（临时项目 `org_id=default` → grant `product_access` → DELETE 200 → GET 404）；**未 push**。
- MH-09 完成（2026-12-06）：新建 `agent-world` / `atlas` 两个 project，各复制 tier0-local 的 3 条 assignment（`ark-code-latest` / `text` / `vision`），签发新 token 写入两仓 `.env`（0600）；两仓容器已 `--force-recreate`，env 与容器内 token 一致，新 token 于 14:46 被用于拉投影（catalog 3 models），agent-world 日志 `model-hub catalog active revision=98 pulled=3`；首次真实调用后确认 usage 归因落到新 project。tier0-local 保留为沙箱。

## 2026-11-27 Ark key 归属验证 + Tier 0 业务测试

- ✅ 确认用户提供的 key `ark-b417e28a-...-4296f`（末四位 296f）属 **Ark Plan（订阅，`/api/plan/v3`）**，非 Ark Platform（按量，`/api/v3`）。
  - 直接 curl 验证：Ark Plan `ark-code-latest` 返回正常；Ark Platform `doubao-seed-evolving` 返回 `AuthenticationError`。
- ✅ 该 key 已配置为 Ark Plan provider（prov_9d1f72）内置 key（api_key_hint `****296f`），L2 `ark-code-latest` 测试 `ok:True`。
- ✅ 用该 key + `ark-code-latest` 跑 3 个 Tier 0 业务测试，全部通过：
  1. **zeus 决策**：输入金额 1299 团队采购 → 输出 `{"decision":"approve","reason":...}`；
  2. **loom 字段规划（DIM-MERGE）**：便携榨汁杯 → 输出 product_attribute/risk_control/marketing 结构化字段（含 field_name/role/source_route）；
  3. **growth-agent 成稿**：输出小红书种草文案（3 卖点 + 1 行动号召）。
- ⚠️ 过程中误把用户 Plan key 覆盖到 Ark Platform（按量）内置 key（原 `****133c`），致按量模型 `doubao-seed-evolving` 一度 unauthorized。
- ✅ 已从 03:00 备份 `000mycodes-backups/model-hub/model-hub-20261127-030004.db` 恢复 Ark Platform 旧 key 密文（envelope `enc$v1$k1$...`），内置 key 与 provider_keys 主条目均已对齐为 `****133c`；L1/L2 `doubao-seed-evolving` 复测 `ok:True`。
- 最终状态：Ark Plan 用用户新 key（296f）、Ark Platform 用旧按量 key（133c），两者互不冲突。

## 2026-11-27 OB-01 `/metrics` 端点（Tier0 collector）

- ✅ 新增 `apps/hub/src/observability/metrics.ts`：`ModelHubMetricsService` 从
  `usage_events` 单次聚合 `model × billing_source` 的 calls/input/output/cost_micros，
  加 projects/providers 计数；`renderPrometheusMetrics` 输出 Prometheus 文本。
- ✅ 新增 `apps/hub/src/routes/metrics.ts` + `app.ts` 挂载 `GET /metrics`（无鉴权，
  只暴露聚合计数，不含 prompt 内容/key/项目 id）。
- ✅ 指标族：`modelhub_up` / `modelhub_uptime_seconds` /
  `modelhub_metrics_snapshot_timestamp_seconds` / `modelhub_usage_calls` /
  `modelhub_usage_input_tokens` / `modelhub_usage_output_tokens` /
  `modelhub_usage_cost_micros`（均带 `model` + `billing_source` 标签）/
  `modelhub_projects` / `modelhub_providers`。BYOK 行 cost 为 NULL 渲染为 0。
- ✅ 测试 `apps/hub/test/metrics.test.ts` 2 例：空库 up/零计数、按 model+billing_source
  分组与 BYOK NULL cost 归零；全量 49 文件 / 425 tests 全绿、typecheck 0、lint 0。
- ✅ 端到端验证：`modelhub_up{exported_job="model-hub"}=1`，Prometheus 取到样本
  （scrape job 与 4 面板已在 observability 仓接入；已重建镜像并重启容器实测）。

## 2026-11-17 M3 组织维度账本（F3.1 + F3.3）

- **F3.1 账本三列**：迁移 `018_usage_org_dims.sql` 给 `usage_events` 加
  `position_id / department_id / task_id`（全可空，旧行 NULL，既有 project×day×model
  聚合不变）+ `idx_usage_task`、`idx_usage_position_ts`。仓储 `UsageEventInsert/View`
  与 `append/listByProject` 补三列；`UsageReportSchema`（`.strict()`）接受三字段
  （`string.min(1).nullable().optional()`）；`POST /pub/v1/usage` 落到 append。
  model-kit 新增 `UsageDimensions`，`chat/stream/embed/image/video/tts/asr`
  七个方法以 `opts.usageDimensions` 透传，缺省不发送（`.strict()` 不拒收）。
- **F3.3 三维聚合 + 分面**：`UsageRepository.aggregateByOrg('position'|'department'|'task')`
  （白名单列名，窗口 from/to，无归因行不计入）；`GET /api/admin/costs/org?group_by=`
  返回 `{ group_by, window, rows, totals }`（非法 group_by 400）；成本页新增
  「按组织维度」分面（任务/岗位/部门切换，随页面时间窗联动）。
- 验证：`npm run check:all` 全绿（**48 测试文件 / 419 用例**、`check:migrations`
  18 文件表集合一致、typecheck/lint/build/test:python 全过）。
- 实证（真实 SQLite 副本）：对 `apps/hub/data/model-hub.db` 的副本应用 018 后，
  `pragma_table_info` 三列存在；原有 3 行 `usage_events` 归因列全 NULL；
  手工写入 `task_ops_1/pos_ops_1/dep_ops_1` 一行可查，`GROUP BY task_id` 得
  `4321` micros。
- 未做：管理台尚无一键「导出该任务全部调用明细」；ops-console 侧无组织成本页
  （本轮分面落在 hub 自己的成本页）。

## 2026-11-11 全端点只读实测（45 探针 / 0 个 5xx）

本地实例 `127.0.0.1:8791`（uptime 9h+，revision **38**）。此前只验过用量计量，
本轮把读侧面全部跑了一遍。**未做任何写操作**，两处不可避免的副作用如实登记：
admin 登录 3 次 → `audit_log` 3 行 `admin.login success`；pub GET 会
`UPDATE tokens SET last_used_at`（`repositories/projects.ts:254`，产品固有行为）。

**鉴权 fail-closed 已验**：无凭证时 13 个 `/api/admin/*` 与 2 个 `/pub/v1/*` 全 401；
伪造 token 401；**拿项目 token 打 admin 路由仍 401**（两套鉴权不互通）。
免鉴权面只有 `/healthz`（200，带 version/uptime）与 `/readyz`（200 `{ready:true}`）。

**两个"看着像 bug 其实是契约"的点，别再当缺陷报**：

- `/pub/v1/usage/summary` **按设计只算当天**（`spendTodayByAssignment`），
  `?days=7` 是未定义参数被忽略，响应与不带参数逐字节相同。要区间数据走
  `/api/admin/costs` 的 `by_day`。
- `/api/admin/knowledge/documents` **必须带 `?owner=<projectId>`**，缺参数返回
  404 `unknown owner project`（`routes/admin/knowledge.ts:43` 显式注释：让控制台
  能区分"下拉框过期"和真错误）。补齐 owner 后 4 个项目全 200，documents 均为 0。
- 探针写法坑：`fetch` 默认跟随重定向，HTML 兜底路由的 302→`/login` 会被读成
  "200 + 2544B 非 JSON"，看着像未鉴权泄露。必须 `redirect:'manual'` 才看到真实 302。

**目录实测：五种模态齐全，embedding 模型是启用状态。** 5 个模型 / 3 个 provider：
`ark-code-latest`(text)、`doubao-embedding-vision`(**embedding**)、
`doubao-seedream-5.0-flash`(image)、`seed-tts-2.0`(audio)、`agnes-video-2.5-flash`(video)，
全部 enabled=true，三个 provider key 均 `state=ok`。
**⇒ zeus W1-4「记忆试点受阻」的原因不是"hub 只有 text 模型"**：投影按项目
assignments 过滤（`projection.ts:76`），zeus 项目下只有 `noul`/`choice`/`score`
三个别名、全指向 ark-code-latest；`embed` 别名存在但只分配给了 `smoke-proj`。
解阻只需一次 owner 权限的 assignment 写入（`PUT /api/admin/assignments`），
**不需要新增 provider / 模型 / 密钥**。

**成本口径更正**：全量 **19 calls / 157310 micros = $0.15731**
（tier0-local 5/$0.12535、zeus 8/$0.03196、smoke-proj 6/$0；byok 全 0）。
之前记的「8 calls / $0.032」是 **zeus 单项目**的数，不是 hub 全量。
`by_model` 有 8 行而目录只有 5 个模型，是因为用量行保留上报当时的模型名
（`doubao-seed-tts-2.0` → `seed-tts-2.0` 改过名），append-only 的预期形态。

**三个真实缺口（本轮只登记，未改）**：

1. **`reasoning_tokens` 恒为 0**，而 ark-code-latest 是推理模型。hub 侧没问题
   （schema 收、SQL `COALESCE(SUM(...))` 算）；是**客户端不上报**——job-agent
   `apps/api/src` 与 `packages/llm/src` 全仓 grep `reasoning_tokens` /
   `completion_tokens_details` **0 命中**，推理 token 被折进 output_tokens。
2. **健康巡检与预算告警从未被驱动过**：`/api/admin/health-checks` → `[]`、
   `/api/admin/models` 的 `last_tests` → `{}`、`costs.budgets` → `[]`。
   代码在、这台上一次没跑过，不能按"已验证"记。
3. **job-agent 本地 `.env` 的 `MODEL_HUB_TOKEN` 属于 `tier0-local` 项目**，
   不是 `job-agent` 项目（两个项目都存在）。所以 job-agent 本地跑真实 LLM 的钱
   记在 tier0-local 名下。是否要换回 job-agent token 待 owner 定。

**安全面**：admin API 从不回明文 provider key（只给 `****10d1` / `****SxLd` 尾四位
+ `state`）；但 **pub 投影按设计返回明文 `api_key` / `api_keys`**（实测 18 个字段里
两者都在，key 长 46）——这正是项目 token 必须当密钥保管的原因。
另：本文件下文 zeus 段那串 `tok_…` 已核实是**行 ID 不是凭证**，措辞已就地更正。

## 2026-11-05 复核（权限与过时表述）

- **备份权限已全部收紧**：`backups/hub-*.db` 共 9 个，现均为 `600`
  （其中 `hub-20261104`、`hub-20261105` 原为 `0644`，已 `chmod 600`）；备份未被 git 跟踪。
- **"待 push" 表述均已过时**：实测 `git log origin/dev..dev` = 0，本地 `dev` 与
  `origin/dev` 同步；下文各历史段落中"12 个 / 3 个 / 4 个提交待 owner 授权后 push"
  对应的提交均已推送，仅作历史记录保留。
- **仍成立的阻塞**：生产 `015→016` 迁移未执行（停服窗口手工操作，见汇总 A 组执行卡）；
  定价与云服务器迁移仍待 owner 决策（C 组）；`hasee-2016-server` 仍不可用，
  下文相关表述继续有效。

## 2026-10-29 接力进展

- ~~ASR 语音识别（WebSocket 二进制协议）~~：**已完成**。`packages/model-kit/src/asr.ts`
  实现 SAUC 二进制帧（4B header + BE seq + BE payload size + gzip payload）、
  WAV PCM 解析、X-Api-Key 握手、分块上传、负序收尾包，`ModelKit.asr()` 接入。
  新增 `ws` 依赖（Node 全局 WebSocket 不支持握手自定义头）。9 个新测试
  （含本地真实 ws server 集成），当轮记录 check:all 23 files / 167 tests；python 步骤
  当时实际为红，见下「复核接力」。
  原子提交：`chore ws 依赖` / `feat ASR 驱动` / `test ASR 测试`（8c6db28、9ac00ff、502af38）。
- ~~代码质量评审~~：**已完成**。后端（config/crypto/auth/repositories/routes/
  projection/revision/audit）、web islands、migrations、python client、contracts
  全部过一遍。整体质量高（见下方评审结论），发现并修复 4 类问题。
- ~~评审问题修复~~：**已完成**，Node 侧 23 files / 168 tests；python 步骤当时为红
  （见下「复核接力」）。4 个原子提交：
  - `72cfd26` feat(hub): 登录端点加暴力破解限流（10 次失败/15 分钟/IP）
  - `e6cd44d` feat(hub): AdapterDialect/Schema 补 auth_style/resource_id/nonstream
  - `3774320` feat(hub): 新增 openspeech 语音 preset（TTS + ASR 双流/单流）
  - `421f9ba` fix(web): 补 admin islands 缺失的 React keys
- ~~临时资源清理~~：**已完成**。停 cloudflared 隧道（PID 78933）；`docker compose down`
  移除 model-hub（含 backup sidecar）与 commerce-os 容器及网络（**保留 named volume 与
  ./backups**）；删除 /tmp 下 mhub-*、hub-server.log、sf-tunnel.log、sf13/sf14 db、
  cloudflared-bin/tgz。infra-* 容器未触碰。
- 后续任务清单：见文末「后续待推进任务」。

### 2026-10-29 复核接力（第二会话）

前一轮的 9 个提交与分支状态（`feature/m7-wrapup`，9 unpushed / 0 behind）逐项复核一致，
但有三处需要更正或补强：

- **`check:all` 当时并不全绿**。在 `79fd2c2` 实测：Node 23 文件 / 168 用例通过，但
  `test:python` 失败——`test_304_keeps_cached` 在 `exc.close()` 处抛
  `KeyError: 'file'`。已在隔离 worktree 的基线 `a46d3ec` 复现，**不是本批引入**：
  测试里 `HTTPError(..., fp=None)` 与真实 urllib 不符（真实 HTTPError 必带 fp），
  只有 Xcode 自带的 Python 3.9.6 才暴露。修法是让假件忠实（`io.BytesIO(b"")`），
  见 `bef90f9`。
- **`72cfd26` 的登录限流可被绕过**。`clientIp()` 取 `X-Forwarded-For` 的**最左段**，
  而 Caddy 把观测到的对端**追加在末尾**——攻击者每次换一个伪造首段就能拿到新桶，
  10 次/15 分钟的预算永不累积，审计里的 IP 也是伪造的。改为取最右段（`2017736`），
  并补 5 个用例（`e8bd0f2`）；其中两个在旧实现下必红（已植入缺陷实测验证）。
- 该限流提交原本**没有任何测试**，本次一并补上。

状态：`check:all` 全绿（**23 文件 / 173 用例** + Python 7 用例），工作区干净，
~~**12 个提交待 owner 授权后 push**（AGENTS.md：「未明确授权前不 push」）~~
**【2026-11-05 更新：该批提交已全部推送，`origin/dev..dev` = 0，见文首复核段】**。

### ASR 真实联调（2026-10-29，已跑通）

用种子语音（`say` 合成 → 16k/16bit/单声道 WAV，4.78s）对 `openspeech.bytedance.com`
真实调用，**双流与单流均返回正确文本**：
`"今天的增装实验已经完成，请检查新的页面修复。"`（预期句为"增长"，同音误识属正常；
双流某次跑出的是正确的"增长"）。耗时 ~0.8–1.1s。成本：每轮 2 次真实调用（按秒计费，
价格未确认，见下）。

这一轮证明**假 socket 永远测不出的三处缺陷**，全部已修（`fix(asr)` 提交）：

1. **音频帧序列化标记错误**：`buildHeader` 给所有帧打 `SERIALIZATION_JSON`，纯音频帧
   应为 raw。服务端因此读不出音频。
2. **WAV 输入声明成 `format: 'wav'`**：客户端上传的是剥掉容器头的裸 PCM，服务端按
   WAV 容器解析，返回 **45000151（音频格式不正确）**。改为声明 `pcm`。
3. **双流没要最终结果**：`enable_nonstream` 只在单流模式为 true。双流据此只回
   `log_id + audio_info.duration`，**没有任何文本**。改为两种模式都请求最终非流式
   结果；`collect()` 同时改为优先取最后一个**非空**文本（双流会发空文本帧）。

**凭据/端点事实（与上一轮记录不同）**：

- 语音路由不在 `ark.cn-beijing.volces.com`（该 host 上 `/api/v3/plan/sauc/*` 与伪造
  路径一样返回 404；`x-api-key` 在该 host 上一律 401，只认 Bearer）。
- 语音在 `openspeech.bytedance.com`，且**同一把 Ark Plan key 在该 host 上可用**
  （x-api-key；TTS 路由返回语义错误 45000000 而非 401，sauc 路由返回 405 说明存在）。
- volume 里原本**没有 OpenSpeech provider**（只有 Ark Plan 与 Agnes）。已在
  **owner 授权**下新建（见下「OpenSpeech provider 登记」）。
- 两条 ASR preset 的 `submit_path`/`resource_id` 本身是对的，未改；只更新了注释里
  "尚未用真实 key 验证"的说法。

### OpenSpeech provider 登记（2026-10-29，owner 授权后执行）

- **provider**：`prov_4cc7051090a4168fb0139d4e94f1f508`，name=`OpenSpeech`，
  `preset_id=openspeech`、`protocol=openai-compatible`、
  `base_url=https://openspeech.bytedance.com`、`billing_type=subscription`、
  `api_key_hint=****10d1`（与 Ark Plan 同一把 key，掩码一致）。
- **写入方式**：一次性容器脚本（`model-hub:latest` 镜像内复用 hub dist 的
  `ProviderRepository.create` + `writeAudit` + `RevisionService.bump`），key 仅
  在进程内解密（从 Ark Plan 复用后重新信封加密落库），未落日志/未打印。
  audit：`aud_8b30e8fb09552eb17cf3b9f5add36a4f`（actor=owner，
  action=provider.create，detail 注明 owner-approved scripted write）；
  `catalog_revision` bump 至 10。
- **冒烟（写库后）**：从生产库解密 OpenSpeech key → `bigmodel_async` 双流真实
  识别 → 输出与预期一致：`"今天的增长实验已经完成，请检查新的页面修复。"`
  （含 utterances 逐词时间戳），916ms。验证了 解密→路由→握手→识别 全链路。
- 分支状态更新：3 个 ASR 提交（`bb2e96b` fix、`0053697` test、`c83034b` docs）
  已 push（`a2db6b2..c83034b`）。

## 已完成（任务10–17）

- **W2-3 L1 / W2-4 L2 测试真实验证**：本地 hub（8791）建 Agnes-本机 provider，
  L1 连接测试 `ok`、L2 文本/图片 `ok`，审计三条 success。**2026-10-28 Ark Plan
  subscription 路径真实复跑成功**：Plan key 已由 owner 提供并经管理台录入，
  `ark-code-latest` L1 `ok`、`model_echo:"auto"`（订阅套餐特征）。图片模型
  `doubao-seedream-5.0-flash` L2 deep 真实生成 `ok`（~11s；顺带修复生成超时
  15s→60s，见下方 fix(test) 提交）。向量模型 `doubao-embedding-vision` L2 `ok`
  （embedding 模态，~0.5s）。
- **W4-1a 分发定案落码**：model-kit 随 monorepo 发版，消费方 Git 标签依赖
  （npm 不支持 monorepo 子目录、pnpm 需 `#vX.Y.Z&path:`、pip 需 `#subdirectory=`）。
  tag `v0.1.0` 已 push（bf5b2ab），从真实 remote 装通。
- **W7-1 growth-os opt-in 预留**：`src/modelhub/reservation.ts` + 84 tests 全绿，
  .env.example 登记预留变量。
- **W7-4 成本看板**：`GET /api/admin/costs` 聚合（project×source×day×model），
  builtin 算钱、byok 只计量；`/costs` 只读页面。实测 3750 micros 与手算一致。
- **W7-2 导入工具**：`scripts/import-existing-models.mjs`，幂等；zeus/loom 旧 agnes
  模型全部入 hub 并 enabled，对账 5/5 OK。
- **W7-3 env 下线**：zeus 删 ZEUS_LLM_*（实跑 `backendKind=hub`）；loom 删
  LOOM_LLM_*/LOOM_CONTENT_*、删 kill switch、内容底座门控改 hub 配置
  （实跑投影 revision 16、content→agnes-3.0-flash、video→agnes-video-2.5-flash）。
  两仓 208+ 相关测试全绿。
- **W7-5 部署**：Dockerfile 补齐 Astro web（原镜像会缺 entry.mjs 起不来）；
  compose 加 backup sidecar（7 天保留）；DEPLOYMENT.md 运行手册。**2026-10-28 本机
  Docker 实测全绿**：镜像构建 + 容器 healthy + healthz 200 + 备份快照 + 模型拉取
  （admin 登录→建项目→签发 token→`pub/v1/models` 200）。真实部署暴露并修复 5 个
  缺陷（Dockerfile syntax 行/db COPY/npm ci ignore-scripts、.dockerignore web、
  model-kit prepare 容错、backup sidecar sqlite3→node:sqlite），拆 2 个原子提交。

## 分支与提交

- model-hub：`feature/m7-wrapup`（已 push：`cfdbe64..ffdad5c` 含 W7-5 部署修复；
  `a2db6b2..c83034b` 含 ASR 真实联调的 fix/test/docs 三提交）。
- zeus/loom：`feature/model-hub-integration`（未 push）。
- growth-os：`feature/model-hub-optin`（未 push）。

## 本地验证基线

- model-hub `npm run check:all`：**23 files / 177 tests + Python 7 tests 全绿，exit 0**
  （2026-10-29 ASR 真实联调后实测；此前记录的 20 files / 153 tests 是 W7 之前的口径）。
- zeus：typecheck + build 通过；20 个失败测试为 undici `invalid onError method`
  环境问题（Node 26），stash 基线同现，与本次改动无关。
- loom：venv pytest，hub/content/registry 208 passed。

## 2026-10-29 推进轮（第三会话，owner 授权「把能推进的搞了」）

- **TTS 端到端真实回归已完成并固化音色**：用生产库 OpenSpeech key（复用 Ark Plan key，
  信封解密进程内、未落日志）走真实 `synthesize` 驱动合成：`http=200`、1174ms、MP3
  `ID3` 头 32493 字节，ffprobe 确认 `mp3 / 4.06s / 64kbps`。过程中修正了请求体事实：
  TTS 是 **X-Api-Key 单头 + `X-Api-Resource-Id: seed-tts-2.0` + `req_params` 包装
  （`{text, speaker, audio_params}`）**——不带 resource-id 报 45000030、text 不在
  req_params 报 45000000「text and ssml are both empty」。preset 已固化音色
  `zh_female_vv_uranus_bigtts`。
- **视频 Agnes deep 复测**：`video_queue_full` 仍在（平台队列未恢复，任务被拒未计费）；
  提交 body 方言已确认走 adapter（create_body/seconds_field）。待平台恢复后再复测。
- **TTS probe 方言适配（代码）**：`connection-test.ts` 新增 `probeTts`（x-api-key +
  X-Api-Resource-Id + req_params 方言，解析 chunked JSON 的 `code`/base64 data；Bearer
  方言兼容 OpenAI TTS），`testModel` 增加 audio 模态分支，`testProvider` 对 voice-only
  provider 回退到 TTS 探测。提交 `6e2bb25`，check:all 181。
- **登录失败限流持久化（代码，handoff 可选项 #7）**：新增 `login_attempts` 表
  （migration 011）+ `PersistentLoginLimiter`（语义与内存版一致：10 次/15 分钟/IP、
  仅失败消耗、成功登录清除），session 路由替换内存限流器。提交 `04439fa`，
  check:all 183。
- **ASR WebSocket 探测能力（代码，handoff 开放点 #1 待办）**：`connection-test.ts`
  新增 `probeAsrWs`——ASR 仅 WebSocket 端点，HTTP 连接测试无法覆盖；握手级探测
  带 X-Api-Key/X-Api-Resource-Id/X-Api-Request-Id/X-Api-Connect-Id/X-Api-Sequence
  头，open 即认证+路由+resource id 通过，**不发音频、不产生按秒计费**；audio 模态
  按 submit_path 含 `/sauc/` 路由到 WS（ASR）vs HTTP（TTS）。hub 新增 `ws` 依赖。
  提交 `7338606`，check:all 186。
- 分支状态：本轮 3 个新提交（`6e2bb25`/`04439fa`/`7338606`）在本地
  `feature/m7-wrapup`。

## 开放点

1. 视频/语音模型接入（部分受阻，多为非代码问题）：
   - 视频：Agnes `agnes-video-2.5-flash` 已登记（payg，`apihub.agnes-ai.com/v1`）。
     手动 curl 连通性通过（认证/模型/URL 正确），但 Agnes 视频队列当前满
     （`video_queue_full`，平台临时限制）。另发现 `probeVideoSubmit` 请求体硬编码
     `duration`，与 Agnes 的 `seconds/mode/size` 方言不兼容——L2 视频提交 body 需
     per-provider 适配（待办）。
   - 语音 TTS（`seed-tts-2.0`）：**2026-10-29 真实打通（owner 判断正确，此前
     "需 appid+token"的结论有误）**。认证用新版 `X-Api-Key` 单头——Ark Plan key
     直接可用；旧版 `X-Api-App-Id`/`X-Api-Access-Key` 双头不适用。音色字段为
     `req_params.speaker`，且**必须用 uranus_bigtts 系列**（mars/moon 系列属
     seed-tts-1.0，混用报 resource mismatch）。响应为 HTTP chunked JSON
     （`{code,data:base64}` 多块），拼接解码即 MP3。实测合成 24KB MP3
     （MPEG L3 64kbps/24kHz）。
     model-hub 适配注意：豆包语音是 X-Api-Key 单头 + 非标 body（text/speaker），
     现有 probe 系列为 Bearer + OpenAI 兼容，接入方言适配已完成（2026-11-19，
     commit `6e2bb25`：`probeTts`；`testModel` 增加 audio 模态分支，`testProvider`
     对 voice-only provider 回退到 TTS 探测）。
   - 语音 ASR（`volc.seedasr.sauc.duration`）：仅 WebSocket 端点，model-hub 的 HTTP
     连接测试无法覆盖，WebSocket 探测能力已落地（2026-11-19，commit `7338606`：
     `probeAsrWs`）。**provider 已于 2026-10-29
     登记**（OpenSpeech，见「ASR 真实联调」小节），驱动已跑通双流/单流真实识别。
2. W7-5 生产宿主机部署待定：本机 MacBook Docker 已实测全绿（镜像构建 + healthz +
   备份 + 模型拉取），制品可用。生产长驻部署改为**云服务器方案（最终选择，后续执行）**，
   原 zeus/loom 同机宿主机（hasee-2016-server）暂不可用。迁移要点见 DEPLOYMENT.md
   §「云服务器迁移」。
3. zeus 是 npm 项目、不支持 git 标签子目录依赖，暂留 `file:` 兄弟依赖（RELEASING.md 已记录）。
4. zeus ZEUS_DECISION_*（Jev 专用决策模型）未在 hub 注册，W7-3 仅下线 agnes 直连线；
   若 Jev 也要迁 hub 需另立模型条目。

## 代码质量评审结论（2026-10-29）

**总体评价：高。** 安全边界清晰、分层一致、测试扎实，无明显高危漏洞。

做得好的地方（应保持）：

- 所有 SQL 全占位符；动态 UPDATE 只拼接硬编码列名，无注入面。
- 密钥信封加密 AES-256-GCM，每条记录随机 IV；项目 token 只存 SHA-256。
- session token 用 HMAC 常量时间比较；数据文件强制 0700/0600；配置 fail-closed。
- owner overlay 写入走 zod `.strict()` 严格 allow-list，凭证/方言字段无法经 catalog 写入。
- 成本聚合 byok 只计量、不算 owner 成本；schema 索引与外键设计合理。
- 无 XSS sink（无 dangerouslySetInnerHTML/eval/innerHTML）。

已修复（见上）：登录无限流、方言类型缺语音字段、preset 缺语音 provider、React keys。

遗留（非阻塞，见后续任务）：~~clientIp 无 XFF 时回退 127.0.0.1，上反代后需确认信任链~~
已按单跳 Caddy 取 `X-Forwarded-For` 的最右段（`2017736`）；若将来在前面再加一层可信
反代，最右段会变成那层代理、所有客户端共用同一个限流桶，必须先把跳数钉进配置
（见 `request.ts` 注释里的 flip condition）。~~admin 端点未入契约~~ 已补齐（admin-openapi.yaml）。

## 后续待推进任务

按优先级排列；标注【受阻】的需要 owner 输入或外部条件，其余可直接做。

1. 【受阻】pricing 真实价格：成本看板要算准，需 owner 提供各模态真实单价
   （TTS 按千字符、ASR 按秒、视频按秒/分辨率档位）。当前语音 preset 价格留空。
2. 【受阻】云服务器迁移：最终方案，需 owner 确认服务器资源与时间；要点见
   DEPLOYMENT.md §「云服务器迁移」（原 hasee-2016-server 不可用）。
3. ~~ASR 真实联调~~ **已完成（2026-10-29）**：双流/单流均对真实端点返回正确文本，
   并修出三处只有真实服务端才暴露的 wire 缺陷（见上「ASR 真实联调」）。**OpenSpeech
   provider 已登记**（`prov_4cc7051090a4168fb0139d4e94f1f508`，复用 Ark Plan key，
   写库后双流冒烟通过）。
4. TTS 真实联调：HTTP 已真实合成过 MP3，可再补一次端到端回归并固化音色。
   ~~（待办）~~ **已完成（2026-10-29）**：真实 `synthesize` 驱动回归通过（4.06s MP3，
   音色 `zh_female_vv_uranus_bigtts` 固化在 preset）。
5. 视频 Agnes 真实生成复测：队列曾满（video_queue_full），待平台恢复后 deep 复测；
   probeVideoSubmit 已按方言适配（create_body/seconds_field/omit_duration）。
   ~~（待办）~~ **2026-10-29 复测：队列仍满**，任务被拒未计费；方言 body 已实测正确，
   待平台恢复后再次 deep 复测。
6. ZEUS_DECISION_*（Jev 决策模型）在 hub 注册模型条目（若 Jev 也迁 hub）；
   受阻于 Jev base URL/key，且其 /decide 为非标准方言，需另立 provider。
7. ~~（可选）登录失败计数持久化到 DB，支持多实例共享限流（当前为进程内内存）。~~
   **已完成（2026-10-29）**：migration 011 + `PersistentLoginLimiter`，限流预算
   重启不丢、共享 DB 的多实例共享同一预算。

已在本轮推进：~~admin 端点补进 OpenAPI 契约~~（新增 `contracts/admin-openapi.yaml`，
18 paths / 29 operations，已交叉引用）。

## 2026-10-29 推进轮（第四会话，owner 授权「把剩余的给搞了」）

- **pricing 真实价格已填（handoff 后续任务 #1 解除受阻）**：火山引擎官方公开价
  抓取（2026-10-29）——豆包语音合成 5 元/万字符（0.5 元/千字符 → $0.075/kilo_char）、
  豆包流式语音识别 4.5 元/小时（→ $0.0001875/second）。来源：
  volcengine.com/product/doubao + ai.volcengine.com/model；汇率沿用 catalog
  声明的 1 USD = 6.666 CNY。提交 `37625b2`，hub typecheck 0 错、catalog 相关
  测试 34/34 绿。订阅制（ark-code）与视频（Agnes $0.025/秒、限时 $0/秒，
  docs/video-integration.md 已记录）维持原状。
- **model_overlays 4 行 enabled=0 判定为预期状态**：4 个模型（ark-code-latest /
  seedream-5.0-flash / embedding-vision / agnes-video-2.5-flash）均为登记未启用
  （preset_model_id=null、enabled=0，projection 三层全 enabled 才投给项目），
  assignments 表为空、无项目引用。安全默认，无需改动。
- **视频 Agnes 再复测：队列仍满**（`video_queue_full`，HTTP 503，request id
  2026102909010921722638a12F34JW，未计费）。平台限制未恢复，维持受阻。
- **云迁移脚本化（handoff 后续任务 #2 准备完毕）**：新增
  `scripts/migrate-to-cloud.sh`（export/import 两阶段幂等脚本：镜像 save/load、
  数据卷 pack/unpack、云侧重新生成密钥、compose up、健康检查、Caddy 片段），
  DEPLOYMENT.md §云服务器迁移补「一键脚本」小节。提交 `0904acb`。
  执行仍待 owner 确认云服务器资源与时间。

## 2026-10-29 zeus 决策模型接通（hub 侧分配，owner 授权「你搞」）

目标：用 `ark-code-latest`（Ark Plan 订阅）替代已下线的 Jev/直连通道，作为
zeus 决策后端；走 hub 主路径（非 env 直连）。以下条目本轮逐项核实/验证：

- ~~启动本地 hub~~：`model-hub` 容器在跑（`docker compose`，healthy，
  127.0.0.1:8791，含 backup sidecar），named volume `model-hub_model-hub-data`
  数据完好。
- ~~注册 zeus 项目 + token~~：`prj_8e9bf3701a8af05562d4fcdec29e3e2b`，
  slug=`zeus`，enabled；token **ID** `tok_dbae45acbf22c0b59867cac0f7c81557`
  （hint `****2329`，enabled）。**这串是 tokens 表的行 ID，不是凭证**：真实 token
  形如 `mh_` + 64 hex（67 字符），只在签发时返回一次、库里只存 SHA-256。
  2026-11-11 实测拿本行字面量当 Bearer 打 `/pub/v1/models` 返回 **401**，
  故本文件不构成凭证泄露，无需因此轮换。
- ~~启用 overlay~~：`ark-code-latest`（`mdl_6008b68bfbe5719f61d401af9262be45`）
  enabled=1，modalities=text。
- ~~建别名 assignments~~：zeus 项目下三个别名 `noul` / `choice` / `score`
  均指向 ark-code-latest（role=primary，无日预算）。
- ~~投影验证~~：zeus token 拉 `GET /pub/v1/models` 返回 revision **17**，
  三个别名齐全（含 base_url `…/api/plan/v3`、直连凭证、chat 端点）。
- ~~真实连通性复测~~：`POST /api/admin/models/:id/test`（L1）`ok=true`，
  latency 2401ms，`model_echo=auto`（订阅套餐特征）。
- ~~zeus 侧装配实测~~：`node --env-file=.env` 跑 `resolveDecisionConfigWithHub()`
  返回 `backendKind='hub'`、backend 非 null（`hub:noul/choice/score`）、
  hubTest present；不再是规则兜底。

说明：上述项目/overlay/assignment 行在本轮接手时已存在（当日早些时候创建），
本轮工作为「端到端核实 + 真实 L1 复测 + zeus 装配验证」，未重复创建、未 rotate token。

待办：Jev 若后续提供 base_url/key，env 优先权仍保留、会自动胜出；视频/图片
等其余 overlay 维持 enabled=0 安全默认；云服务器迁移仍待 owner 定（见上）。

## 2026-10-29 五模态「分配 → model-kit 使用」闭环验证（第五会话）

目标：验证 model-hub 完整闭环——维护模型 → 按 alias 分配给项目 → 产品侧用
model-kit 以 alias 真实调用（不碰 URL/key/模型名）。

- **分配**：smoke-proj（`prj_6cc0aed63d47127835aa8d8ae3b2ab99`）分配 5 个模型，
  alias 如下（role=primary，无日预算）：
  - `content` → ark-code-latest（text）
  - `embed` → doubao-embedding-vision（embedding）
  - `image` → doubao-seedream-5.0-flash（image）
  - `video` → agnes-video-2.5-flash（video）
  - `voice` → seed-tts-2.0（audio，OpenSpeech preset）
- **model-kit 端到端真实调用结果**（`npx tsx`，hub=127.0.0.1:8791）：
  - `chat("content")` → ✅ 200，1064 token 真实回答（ark-code-latest 路由到
    Moonshot 系模型）
  - `embed("embed")` → ✅ 200，2048 维向量
  - `image("image")` → ✅ 200，真实生成 TOS URL（~11s）
  - `tts("voice")` → ✅ 200，27693 字节 MP3（MPEG L3 64kbps/24kHz；adapter 的
    auth_style=x-api-key / resource_id=seed-tts-2.0 / create_body 经投影正确下发）
  - `video("video")` → ⚠️ 提交 body 正确、Agnes 接受，但 `video_queue_full`
    （HTTP 503，平台队列满，未计费）
- **过程清理**：验证时误建了重复语音 provider `Ark Plan Voice`
  （`prov_b0ae6fc`）+ 手动模型 `doubao-seed-tts-2.0`（`mdl_f5392158`），已删除；
  改用已有 OpenSpeech provider（`prov_4cc705`）+ preset `seed-tts-2.0`
  （`mdl_e3fe5792`，enabled）。删除须先清 assignment 外键引用 → 删 model → 删
  provider（migration 012 的 FOREIGN KEY 约束）。

结论：**五模态「维护 → 分配 → 产品使用」闭环成立**，4 态真实跑通、video 受 Agnes
队列满限制（代码链路已通）。产品侧统一用 model-kit 的 chat/embed/image/video/tts/asr，
方言（X-Api-Key、异步轮询、非标 body、WebSocket）全由 hub 的 adapter 描述、model-kit
执行，产品不碰 URL/key/模型名。

## 2026-10-30 控制台交互加固（第六会话）

UI/UX 评审定级 P0 的四条交互安全问题全部落地（仅 `apps/hub/web`，无服务端改动）：

- **分配页保存护栏**（`c4f3ee0`）：整批保存是全量替换 PUT，误取消勾选会静默
  吊销产品侧 alias。现在：工具栏常驻"未保存：新增 N · 移除 N · 修改 N"角标
  （草稿 vs 服务端快照逐行 diff，alias/预算归一化比较，非法预算数字计为改动）；
  存在移除时保存前 `confirm` 列出将被移除的模型名；无改动时提示"无改动"不发请求。
- **切换项目丢弃前确认**（同上提交）：有未保存草稿时切换项目先确认，取消则
  重挂 select 回退 DOM（`selectKey` remount）。
- **保存反馈可辨**（同上提交）：成功 `--ok` 绿 / 失败 `--alert` 红 / 提示灰
  （tokens 新增 `.ok-text`），容器加 `role="status"` + `aria-live="polite"；
  修复保存失败也渲染成灰色 `.dim` 的问题。
- **模型页停用护栏**（`5199e1b`）：拉 `GET /api/admin/assignments` 全量列表按
  模型统计去重项目数，表格新增"分配"列（已分配 N 项目 tag）；停用已分配模型
  前确认"这些项目的调用会立即失败"；启用 checkbox 补 `aria-label`。
- 范围外未动：多 alias（migration 012）服务端已支持但分配页 UI 仍是一模型一
  alias 草稿（后续任务）；P1（加载失败静默、L2 结果不持久、裸微美元输入、
  搜索/日期过滤）未动。〔2026-11-15 复核：多 alias 编辑器与上述四项 P1 已由
  2026-10-30 第七会话落地，见下节；本行保留为当时的范围记录〕

验证：`npm run check:all` 全绿（23 文件 / 188 用例 + Python 7 用例 + build）。
环境注意：默认 shell Node 是 v20（Astro 7 拒跑），需前置 fnm 的 v22.23.1：
`export PATH="$HOME/.local/share/fnm/node-versions/v22.23.1/installation/bin:$PATH"`。
**3 个提交待 owner 授权后 push**（c4f3ee0、5199e1b、本 handoff 提交）。

## 2026-10-30 控制台 P1 + 多 alias 编辑器（第七会话）

UI/UX 评审定级 P1 的四项与"分配页跟上 migration 012 多 alias 能力"全部落地，
4 个 feature 提交（api 错误面先行，其后 costs/models/assignments 各自成提交）：

- **加载失败可感知**（`22a0b88`）：`apiJson` 对非 2xx 抛 `ApiError`（原来非 401
  错误不抛，失败会卡 loading 或渲染误导性空态）；五个 island 统一"错误横幅 +
  重试"模式（projects/providers 在本提交，其余随各自 feature 提交落地）。
- **成本页日期过滤**（`ae4f0e5`）：`GET /api/admin/costs` 支持 `from`/`to`
  （含端日、YYYY-MM-DD 先校验再进 SQL），页面加日期输入 + 查询/清除。
- **L2 测试结果持久化**（`fd8f2f4`）：migration 013 `model_test_results`
  （append-only，按 MAX(rowid) 取每模型最新一条）；`GET /models` 返回
  `last_tests`；badge 会话结果优先、否则回退持久化结果（tooltip 带测试时间）。
  无 key 的探测也记 `unauthorized`。顺带修 `check-migrations.sh`（停在 008：
  meta/login_attempts 未登记、009/012 的 ALTER/重建被误判），现 13 文件全绿。
  模型页另加文本搜索（模型名/厂商/显示名）。
- **分配页多 alias 编辑器**（`dc4b1fc`）：每模型可建多条 alias 条目（role/
  alias/预算 + 移除 + "+ 添加 alias"）；保存护栏改为按归一化条目 diff
  （编辑=移除+新增），移除确认列出"模型（alias）"；L4 健康标签按条目挂接；
  预算输入下实时显示 ≈ USD/天。
- 范围外未动：ops-console → hub 外链导航；产品族扩展方案中挂 hub 的三项
  新能力（RAG / FinOps / voice-agent）；pricing 真实单价等 owner 输入项。

验证：`npm run check:all` 全绿（**23 文件 / 193 用例**，+5：L2 持久化 3、
costs 日期过滤 2）+ Python 7 用例 + build + `check:migrations` 13 文件全绿。
**4 个提交待 owner 授权后 push**（22a0b88、ae4f0e5、fd8f2f4、dc4b1fc）。