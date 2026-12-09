# Tier 0 用量覆盖实测（2026-12-07）

身份与模型两个维度在 `25-tier0-sso-runtime-2026-12-07.md` 里已经逐产品走完三段跳转。
这份文档只回答一个问题：**九个 Tier 0 产品里，有几个的 token 真的记进了 hub，剩下的为什么没记。**

所有数字取自 hub 容器的 SQLite：

```bash
docker exec model-hub node --experimental-sqlite -e "
const {DatabaseSync}=require('node:sqlite');
const db=new DatabaseSync('/data/model-hub.db',{readOnly:true});
console.log(db.prepare('select p.slug, ... from projects p').all());"
```

查询时间 2026-12-07 22:29（CST）。

## 一、三维矩阵

| 产品 | 登录走 hub | 模型走 hub 目录 | 用量进 hub | 实测依据 |
|---|---|---|---|---|
| auriga | ✅ | ✅ 2 个 assignment | ✅ **378 条**，最新 14:29 | 事件表实时增长 |
| zeus | ✅ | ✅ 6 个 assignment | ✅ **596 条** | 最新 2026-11-25，本轮未造新流量 |
| loom | ✅ | ✅ 1 个 assignment | ✅ **本轮打通**，1 条 | 修复后首次落库，见第二节 |
| atlas | ✅ | ✅ 3 个 assignment | ❌ 设计不报 | BYOK：用户自带 key，`cost_micros` 恒 null |
| agent-world | ✅ | ✅ 3 个 assignment | ❌ 无流量 | `runs` 表 0 行，从未真正跑过任务 |
| commerce | ✅ | ❌ **0 个 assignment** | ❌ 无流量 | 连目录都没分配，调用也解析不到模型 |
| job-agent | ✅ | ✅ 1 个 assignment | ⚠️ 3 条（2026-11-16） | 只跑过一次验证 |
| argus | ❌ 未注册 project | — | — | 无任何模型调用 |
| themis | ❌ 未注册 project | — | — | 无任何模型调用 |
| tier0-local | — | ✅ 3 个 assignment | ✅ 55 条 | 本地杂项调用 |

**能算"完整记下来"的是三家：auriga、zeus、loom。** 另外三家有通路但没流量（agent-world、commerce、job-agent），
两家按设计不该有（atlas 的 BYOK），两家不适用（argus、themis）。

## 二、loom 为什么一直是 0 条

上一轮把 `gateway.chat` / `gateway.embed` 接上了 `hub.report_usage`，代码看着对、单测也绿，
但真打一次模型之后 hub 里一条都没有。根因不在 gateway，在 **`feature` 字段**：

hub 的 `UsageReportSchema` 把 `feature` 定义成**封闭枚举**（`apps/hub/src/reporting-schemas.ts`
的 `USAGE_FEATURES`，共 27 个标签），注释写得很明白——它是成本看板的低基数分组键，
未知标签直接 400 拒，不许静默碎片化图表。

而 loom 传的是自己的场景名：`ARTICLE-GEN`、`CAT-RECOG`、`CARD-REWRITE`……全部不在枚举里，
于是每次上报都是 `400 Bad Request`，被 `report_usage` 的 `except Exception` 吞成一行 warning。
**事件从来没进过库**，所以"接了上报"和"有数据"之间差着一整个枚举。

同一根因还有第二处：`video_studio/service.py` 直接 `feature=VIDEO_GEN_SCENE`（值是 `"VIDEO-GEN"`），
视频用量同样一直是 400。

修法是按模态归并到已登记标签，scene 维度的细分留在本仓审计里：

| loom 模态 | 上报的 feature |
|---|---|
| text | `text` |
| image | `image` |
| video | `video` |
| embedding | `embed` |

`_hub_feature()` 做这件事，`_HUB_FEATURE_BY_MODALITY` 是那张表；视频路径改成字面量 `"video"`。
两条都加了单测：一条钉映射结果，一条钉"这五个值必须都在 hub 的枚举里"，防止有人再改回去。

### 修复后的实测

```
$ docker exec -w /app infra-backend-1 python /tmp/loom-dbg.py
OK doubao-seed-evolving 356 1344
```

落库结果：

```
feature  provider  model                 assignment_id                          in    out   cost_micros  ts
text     ark       doubao-seed-evolving  asn_ea33a7e7bfe8574af9107c434cdff1bc  356   1344  6368         2026-12-07T14:26:10Z
```

356 输入 / 1344 输出 / 6368 微美元，与调用返回的 token 数逐位一致。

容器重建（镜像里带着修复，不是 `docker cp` 进去的）之后再打一次，仍然落库：
`356 / 600 / 3020 micros`，`ts=2026-12-07T14:39:19Z`。

## 三、剩下五家为什么没数据

**atlas —— 设计如此。** BYOK 产品侧全包，hub 只给目录不给 key，`billing_source` 记 `byok`、
`cost_micros` 留 null。它不产生记账事件不是缺陷，是分工。

**agent-world —— 有通路无流量。** 3 个 assignment 都在，`runs` 表 0 行。这不是代码问题，
是它还没被真正用过；等有真实任务跑起来自然会有数。

**commerce —— 缺配置（已补）。** `assignments` 表里 commerce 原本是 0 行，连 `text` 都没分配。
它的 SSO 是通的（`ops_session` 正常），但模型面调不到 hub 目录，所以既不会走 hub 也不会报用量。
本轮补了一条 `text → doubao-seed-evolving` 的 assignment（`asn_0c33202591248612ac7cb8cd5df634ed`），
通路已具备，等它自己产生流量即可，不需要改代码。

**job-agent —— 只验过三次。** 2026-11-16 的 3 条事件，之后没再跑过。

**argus / themis —— 不适用。** 两个仓没有任何模型调用（纯工具/知识类），hub 里也没注册 project。
它们要不要建 project、要不要加 CLI 级 hub 身份，是产品定位问题，不是接入问题。

## 四、这轮改了什么

| 仓 | 文件 | 内容 |
|---|---|---|
| loom | `backend/app/core/model_registry/gateway.py` | `_hub_feature()` + 模态映射表，`_report_hub_usage` 改用映射后的标签 |
| loom | `backend/app/content/video_studio/service.py` | 视频用量 `feature` 由 `VIDEO-GEN` 改为 `video` |
| loom | `backend/tests/test_hub_projection.py` | 两条新单测：映射结果、枚举闭合 |
| loom | `infra/docker-compose.yml` | 前端端口回归契约的 `3000:3000` |
| loom | `infra/docker-compose.local.yml` | 新增本地 overlay：前端挪 3031 + 回调地址跟着改 |
| loom | `.github/workflows/ci.yml` | `infra-static` 门纳入新 overlay |

顺带修掉的一个契约冲突：上一轮把基座的 `ports` 从 `3000:3000` 改成了 `3031:3000`，
撞上 `test_deployment_artifacts_contract` 的部署断言（前端必须发布 3000）。
正确的分层是**基座守契约、本地用 overlay 改端口**，所以基座改回 `3000:3000`，
新增 `docker-compose.local.yml` 承接本机 3031 这个事实。两个测试文件现在都是绿的。

## 五、复现

```bash
# 1. 造一次真实调用（容器内，走 gateway → hub 模型 → 上报）
docker cp /tmp/loom-dbg.py infra-backend-1:/tmp/loom-dbg.py
docker exec -w /app infra-backend-1 python /tmp/loom-dbg.py

# 2. 查落库
docker exec model-hub node --experimental-sqlite -e "
const {DatabaseSync}=require('node:sqlite');
const db=new DatabaseSync('/data/model-hub.db',{readOnly:true});
console.log(db.prepare(\"select feature,model,input_tokens,output_tokens,cost_micros,ts
  from usage_events where project_id='prj_5c138bc4b8cb3847d1c2cfc3da005367'
  order by ts desc limit 5\").all());"
```

注意：脚本里必须自己调一次 `hub.sync_hub_projection()`。投影是**进程内单例**，
新起的 Python 进程默认没有投影，会静默回退 synthetic 而不报错——第一版脚本就是这么被骗过去的。

## 六、仍然不完整的地方

- **loom 的图片路径没有上报。** `resolve_image_route` 只有路由解析，没有对应的 `report_usage` 调用；
  目前也没有图片场景在用，属于"等有需求再补"。
- **`feature` 丢失了 scene 维度。** hub 只看到 `text`，看不到是哪个技能烧的 token。
  要恢复这一层，得在 usage 契约里加一个可选的 `scene` 字段——这是 hub 侧的契约变更，需要单独拍板。
- **zeus 本轮没有造新流量。** 596 条是 2026-11-25 之前的历史，它的上报代码这轮没动过，
  所以判定为"通路在"，但严格说这不是本轮的运行时证据。

## 七、后续：三家用 kit 的客户端也在静默（2026-12-07 晚）

loom 修好之后追了一句"其余三家是不是也静默"，答案是：**两家是，一处是更深的坑。**

### 7.1 谁静默

| 产品 | 上报路径 | 观察者 | 结论 |
|---|---|---|---|
| zeus | 自己的 `hub-backend.ts` | `onUsageReportFailed` → `log.error` | 早已有，吵 |
| auriga | 自己的 OpenAI driver + `reportUsageInBackground` | 本轮补 | 之前完全静默 |
| commerce-os | `kit.chat(alias, messages)` | 本轮补 | 之前完全静默 |
| commerce growth-os | `createReservedModelKit` | 本轮补 | 之前完全静默（且该入口尚未被调用） |

kit 的 `postUsage` 里 `onError?.(...)` 是**可选**观察者：不配，失败就没有任何痕迹。
这是设计（上报不许打断业务），代价是产品不配就等于把账本扔了。

### 7.2 更深的坑：kit 把模型别名当成 feature

`packages/model-kit/src/index.ts` 的 7 个上报点（chat / stream / embed / image /
video / tts / asr）全都这么写：

```ts
this.reportUsage(alias, model, ...)   // 形参名是 feature
```

而 hub 的 `UsageReportSchema.feature` 是**封闭枚举**（`USAGE_FEATURES`，27 个标签）。
于是任何 alias 不在枚举里的产品，上报必 400——**和 loom 那次是同一个根因，只是藏在 kit 里**。
`test/driver.test.ts` 里甚至用 `feature: 'noul'`（zeus 的 alias，不在枚举中）当正常值，
说明这个语义错位从来没被断言过。

修法：每个上报点改传自己的模态标签（`chat`/`stream`/`embed`/`image`/`video`/`tts`/`asr`，
全部在枚举内），并新增 `ModelKitOptions.feature` 让产品自报业务面。
回归测试 `test/usage-feature.test.ts` 用 `noul` 这个 alias 走一遍 chat，断言
`body.feature === 'chat'` —— 旧代码会失败。

**这条修复要 `@bayjf/model-kit@0.5.1` 才落到产品。** 当前三家碰巧都安全
（auriga 不走 `kit.chat`；commerce 的 alias 默认 `text`，在枚举内），属于埋雷未炸。

### 7.3 运行时证据（auriga）

- 基线：`prj_fda5c90c64823aca39c48ef4e6db16e7` 441 条，`max(ts)=15:05:43Z`
- 用重建后的 CLI 真跑一次：`node dist/cli.js -p --model code "reply with the single word: pong"`
- 结果：stdout `pong`，stderr **无 REJECTED**；库内 443 条，新增行 `feature=chat`、
  `model=ark-code-latest`、`7414 in / 18 out`、`cost_micros=18805`、`ts=15:06:01Z`

auriga 还有一个容易误判的点：**上游不返回 `usage` 时它一条都不报**（宁可不记，也不记成 0）。
测试里 fake upstream 一开始没带 `usage`，上报次数就是 0，不是 bug。

### 7.4 提交

| 仓 | 提交 | 内容 |
|---|---|---|
| model-hub | `b835ecf` | kit 的 feature 语义修复 + `options.feature` + 回归测试 |
| auriga | `66016c9` | hub adapter 补观察者（4xx 标 REJECTED）+ 端到端测试 |
| commerce | `474360c` | 两个 kit 入口补观察者 + 可测的 4xx/5xx 分类 + 换掉从未被执行的旧测试 |

### 7.5 0.5.1 已发布，四家已升（同日 23:20）

- npm：`@bayjf/model-kit@0.5.1`，`dist-tags.latest = 0.5.1`，
  tarball 内 `dist/index.js` 可见 7 个 `usageFeature('…')` 调用。
  复核方式：`curl -s https://registry.npmjs.org/@bayjf%2fmodel-kit/0.5.1`。
- 仓库：model-hub `0586626`（bump），auriga `8a93524`、zeus `b3491f2`、
  commerce `de467f4`、agent-world `acbb08c8`（各自的 lock 更新）。
- 消费面：四个 JS 产品全部 `<0.5.1>`；loom 走 Python client，不在此列；
  atlas / job-agent 无 kit 依赖。

一个发布期的坑记一下：本机 `npm config get registry` 是 npmmirror，
`npm view` 会因为镜像缓存滞后报 404，看起来像发布失败；实际第一次 `publish`
就成功了，第二次因此报 `E409 Cannot publish over previously staged version`。
判定是否真的上架，只认 `curl registry.npmjs.org/<pkg>/<version>`，别用 `npm view`。

### 7.6 一个与本轮无关但会误判的本地失败

`agent-world` 的 `src/api.model-catalog.test.ts` 有 4 条会红，原因是仓库根有
`.env`，里面写着真实的 `MODEL_HUB_URL` / `MODEL_HUB_TOKEN`，于是
`isHubConfigured()` 为真，`PUT /api/admin/model-catalog` 按设计返回
**410 `catalog_synced_from_hub`**（hub 激活时内置目录只读）。

验证：`MODEL_HUB_DISABLED=1 pnpm --filter @agent-world/server exec vitest run src/api.model-catalog.test.ts`
→ 11 passed。CI 没有 `.env`，所以是**本地专有的红**，不是回归。

### 7.7 atlas 与 job-agent：不是"没接"，是"接了但发错"

之前把它们记成"没有 kit 依赖"，实际两家都已接完身份、目录，缺的是同一个东西。

**atlas（Python）** —— 目录、SSO、上报三样齐全：

- `src/atlas/llm/hub.py` 用 `model_hub_client` 拉目录，`HUB_PROJECT_SLUG = "atlas"`
- `src/atlas/api/routers/model_hub_sso.py` 走 PKCE
- `src/atlas/llm/metering.py` 的 `_report_usage_to_hub` 在 `assignment_id` 存在且
  非 BYOK 时上报

问题出在这一行：

```python
feature=caller,          # caller 是 "condition_llm" / "cycle_judge" / "ai_decision"
```

`condition_llm`、`cycle_judge` 都不在 hub 的 27 个标签里，每次必 400；而包住它的
`except` 写的是 `logger.debug("hub usage background report failed")`，
**一条被拒的上报和一次根本没发生的调用，在日志里长得一模一样**。
这就是 atlas 有 3 个 assignment 却 0 条用量的原因。

修法：加 `_HUB_FEATURE_BY_CALLER`（`cycle_judge → judge`、`condition_llm → analysis`、
未知 → `chat`），并把 `hub.report_usage` 的 `except` 拆成 4xx（error，带响应体）
与 5xx/网络（warning）。

**job-agent** —— 依赖是 vendored 的 `@model-hub/model-kit@0.4.0` tarball，
一个已经不再发布的 scope，等于比所有产品落后两个版本。`reportUsage` 有两处静默：

1. `if (!model) return` —— assignment 不在目录里就悄悄丢
2. `postUsage(...)` 没传观察者 —— 4xx 无痕

修法：换到 `@bayjf/model-kit@^0.5.1`，两处都改为打日志（4xx 标 rejected），
并给 `ResolvedBuiltin` 补 `jd`，为 JD 抽取走 hub 投影铺路。

一个绕不开的坑：`job-agent` 的 `engines.node` 是 `>=24.22.2`，而 husky 的
pre-commit 会跑 typecheck，用系统默认的 Node 22 提交会直接被
`ERR_PNPM_UNSUPPORTED_ENGINE` 拦下。提交前必须
`export PATH=/tmp/node-v24.22.2-darwin-arm64/bin:$PATH`。

### 7.8 收口后的统一口径

| 项 | 状态 |
|---|---|
| kit 版本 | 五个 JS 产品全部 `@bayjf/model-kit@0.5.1`；job-agent 从 0.4.0 追平 |
| 上报失败可见性 | zeus / auriga / commerce / job-agent / atlas / loom 六家都区分 4xx 与 transport |
| `feature` 语义 | 一律是 hub 枚举里的低基数标签，不再混入模型 alias 或内部 caller 名 |
| 仍未上报 | argus / themis 无模型调用；commerce 的 growth-os 预留入口尚未被业务调用 |

### 7.9 JD 抽取：最后一块只在本地记账的用量

job-agent 的钱包里有三笔 LLM 支出——润色、求职信、JD 抽取。前两笔早就
`reportUsage` 到 hub 了，第三笔一直只写本地 `usage_events`。原因不在上报
逻辑，在**装配顺序**：

```ts
// jd 端口在 235 行按 LLM_* env 装配
// hubCatalog 在 265 行才创建
```

JD 端口先建、hub 后到，于是它永远拿的是 env 凭证那一条路。即使 hub 完全
可用，这笔 token 也不会出现在共享账本上。

修法是把覆盖放在 hub 装配之后，且只覆盖这一个端口：

- `index.ts` 在 `hubCatalog` 就绪后调 `resolveBuiltin()`，把 `builtin.jd` 装进
  `agentConfig.jdExtractor`，并把 `builtin.model.assignmentId` 写进
  `jdExtractorMeta`（新增字段，纯 env 装配时为 `null`）
- `agentConfig.jdUsageReport` 是新增的上报通道，闭包捕获 `hubCatalog`，
  固定 `feature: 'jd_extraction'`
- `agent-runner.ts` 的 `enrichReadyIntentsWithJd` 在抽取成功后先写本地表，
  再调 `jdUsageReport`；两层都包了 try/catch，上报坏了不能吞掉报告本身

**hub 侧同时扩了枚举**：`USAGE_FEATURES` 原本没有 `jd_extraction`，
不先加就是 400。已加到 `reporting-schemas.ts` 和 `contracts/schemas/usage-request.json`，
并把 `model-hub` 镜像重建上线。

验证方式（避免用假数据污染账本，测完即删）：

```bash
curl -s -X POST http://127.0.0.1:8791/pub/v1/usage \
  -H "Authorization: Bearer $MODEL_HUB_TOKEN" \
  -d '{"project":"job-agent","feature":"jd_extraction",...}'
# → {"accepted":true}  HTTP 200
```

前三次 400 的报错分别是 `http_status` / `cached` / `ts` 缺失——这是
`UsageReportSchema.strict()` 的正常拒收，不是 feature 的问题；`feature`
那关第一次就过了。

**仍有一个开关没开**：`AGENT_JD_LLM_ENABLED` 在本机 `.env` 里未设置，
所以 JD 抽取整条链路目前不会触发。接线已完成，打开即上报；是否开、
按什么频率开，属于成本决定，留给 owner。

### 7.10 两条"看起来是漏记"的复核结果

**loom 的图片路径：不是漏记，是功能未接。**

`gateway.resolve_image_route()` 和 `image_drivers.generate_image()` 都写好了，
但**全仓没有调用点**——`grep resolve_image_route` 只命中定义本身。
所以 loom 目前根本没有"文生图"这条业务流，自然没有用量可报。
真要接，是一个新功能（任务表、审核、秒数/张数计价），不是补一行 `report_usage`。

已上报的两条路径是完整的：chat/embed 走 `_hub_feature(scene)` 按模态归并
（`text`/`embed`/`image`/`video`），视频走 `video_studio` 的 `feature="video"` +
`quantity=seconds`。

**atlas 的真实流量：hub 侧已验收，上下游被网络挡住。**

在 hub 上直接以 atlas 的 project token 发一条 `feature=analysis`：

```
{"accepted":true}   HTTP 200
→ usage_events 落行：feature=analysis, model=doubao-seed-evolving,
  input=42, output=7, cost_micros=69
```

这是 atlas 在这个账本上的**第一条**记录（此前 `count(*)` 恒为 0）。

但把 atlas 自己的 `complete_with_usage` 真跑通做不到，原因是环境：

- 容器 `atlas-atlas-1` 出不去外网：`apihub.agnes-ai.com` 直连超时，
  litellm 连 `raw.githubusercontent.com` 也报证书/不可达
- 本机跑 `uv run` 同样 `APITimeoutError`

也就是说：**"atlas 把 feature 映射对、hub 收下"已验证；"atlas 在真实业务流量里
自动记上"未验证**，缺的是一次能连通上游的调用，不是代码。

