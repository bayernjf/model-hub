# Usage 计量与成本可观测性设计

> 状态：draft
> 最后核对：2026-12-06
> 说明：本文是 model-hub 仓内的方案草案，按需求放在本仓 `docs/`；正式 Tier 0 设计事实源仍以 `bayjf/docs/tier0/` 为准（见 `AGENTS.md`）。
> 事实源：本文档（方案草案）；线上字段契约以 `contracts/schemas/usage-request.json` 为准
> 关联：`docs/billing-model.md`、`docs/cost-governance.md`、`packages/model-kit/src/reporter.ts`

## 1. 结论先行

1. **调用方需要改代码，但只需要改一次。** model-hub 是控制面，不是推理代理：它只下发 `base_url + api_key + model`，调用方拿到后直连厂商。请求不经过 hub，hub 不可能自动知道一次调用发生了什么。
2. **推荐把上报收敛到 `@bayjf/model-kit` 的 reporter。** 已经通过 model-kit 的 `chat` / `stream` / `embed` / `image` / `video` / `tts` / `asr` 调用的项目，升级依赖并补齐调用面标签即可；auriga 这类自己实现适配器的项目，接一个薄 reporter，不需要重写模型层。
3. **不建议为了统计把 hub 改成推理代理。** 代理确实能做到“调用方零改动”，但要接管流式转发、密钥注入、错误重试、配额与延迟，属于架构级改动；当前只为 usage 不值得。
4. **来源由 project token 决定，不由请求体里的 `project` 决定。** auriga 要用自己的 `auriga` 项目 token；如果和别的产品共用 token，用量会记到共享项目名下，无法区分来源。

## 2. 问题与现状

hub 已经有账本和读数面：

- `usage_events`：一次调用一行，字段覆盖 project、feature、provider、model、assignment、input/output/cache/reasoning tokens、quantity、http_status、cost、degraded、org 维度、ts。
- `POST /pub/v1/usage`：append-only 写入；project token 鉴权；hub 在写入时按 assignment 的 pricing 计算 `cost_micros`。
- `GET /pub/v1/usage/summary`：按 assignment 返回 UTC 当日花费与预算水位。
- `GET /api/admin/costs`：按项目 / 模型 / 天聚合，含 calls、tokens、cost、预算水位。
- `GET /metrics`：Prometheus 计数。

缺的不是“表”，而是“调用方把每次调用写进来”。当前各产品的接入方式并不统一：

| 调用方 | 接入方式 | hub 现在能看到吗 | 主要缺口 |
|---|---|---|---|
| commerce / commerce-os | model-kit 高层方法 | 经 kit 的调用能看到 | cache/reasoning/quantity 不完整 |
| job-agent | model-kit + 自定义 `reportUsage` 包装 | 已上报 | 字段与新口径未完全对齐 |
| zeus | model-kit + `reportUsageInBackground` | 已上报 | cache/reasoning 未补齐 |
| agent-world | 自定义 `usage-report.ts` | 已上报 | 未复用共享 reporter，口径易漂移 |
| auriga | 自定义 `ModelHubAdapter`，只拉目录 | **看不到** | 没有 reporter；流式 usage 也可能缺失 |
| Python 客户端 | `clients/python` 的 `report_usage` 原语 | 只有调用方主动调用才看得到 | 没有自动包装 |
| 新接入产品 | 直接 fetch / 第三方 SDK | 默认看不到 | 需要接入约定 |

结论：**如果产品自己发 HTTP 请求给厂商，它就必须自己上报；如果它走 model-kit 的高层方法，上报由 kit 代劳。** 这不是 hub 配置能解决的。

## 3. 目标与非目标

### 3.1 目标

- 目标态是每一次真正发到厂商的模型调用都产生一条 usage 事件；v1 先做到“大部分可见”，可靠性（重试、幂等）在 v2 补。
- 来源可按 `project` 识别（auriga、zeus、job-agent 等），调用面可按 `feature` 识别（CLI、ACP、eval 等）。
- 事件包含行业常见的计量字段：calls、input/output tokens、cache read tokens、reasoning tokens、非 token 模态的 quantity、http status、cost、时间。
- hub 看板能按项目、模型、天、调用面看到上述数据；成本可按 assignment 对账。
- 上报失败不影响主调用；不把 prompt / completion / 文件内容 / 用户身份写进账本。

### 3.2 非目标

- 不在 hub 里保存 prompt 或 completion 正文。
- 不做终端用户级计费（当前是 owner 单用户、项目级归因）。
- 不做硬实时预算扣减；预算是分钟级软限额，已有 `cost-governance.md` 定义。
- 不把 hub 改成推理代理；代理方案只在“确实需要零代码接入”时单独立项。
- v1 不追求 exactly-once；先做到“可见、可对账”，可靠性在 v2 补。

## 4. 归因模型

一次事件按以下层级归因：

```text
project token
  └─ project（权威来源，hub 从 token 解析，忽略请求体伪造）
       └─ feature（调用面，调用方填写）
            └─ assignment_id / model（实际执行的模型，来自目录；fallback 时是实际 fallback）
                 └─ org 维度（可选：position / department / task）
```

规则：

1. **project 以 token 为准。** 请求体仍保留 `project` 字段是为了契约兼容和日志可读，但 hub 落库使用 `auth.project.id`；调用方不能通过改 body 把用量记到别的项目。
2. **feature 是调用面，不是 session id。** 推荐稳定、低基数命名：`cli.chat`、`acp.prompt`、`eval.judge`、`api.rewrite`。不要把每次请求的 UUID、用户输入、文件路径放进 feature。
3. **model / assignment 是实际执行值。** 发生预算 fallback 时，上报实际执行的 fallback assignment，并置 `degraded=true`；不要用请求的 primary 冒充实际执行。
4. **项目 token 不要跨产品共用。** 想让 hub 显示“auriga”，就给 auriga 独立 project + token。共用 `tier0-local` 之类的 token，账本只能看到共享项目，看不到具体产品。
5. **v1 不引入 session/trace 维度。** 需要“某次 run 花了多少”时，v2 再加 `session_id` / `trace_id`，不要用 feature 硬编码。

### 4.1 产品维度：一个产品一个 project

当前 hub 没有 `product` 字段，`project` 是唯一的租户维度。要让看板回答“哪个产品用了多少”，v1 采用最简单、最不容易造假的规则：

> **一个产品 = 一个 project；project slug 就是产品 slug；project 的 `display_name` 写产品名。**

这样：

- “产品”不需要新字段，`/costs` 的 `by_project` 就是 `by_product`。
- project token 仍然是权威来源，客户端不能通过改 body 冒充别的产品。
- 同一产品的 dev / prod / 本地环境用同一 project 下的多把 token；不要建 `product-dev`、`product-prod` 两个 project，否则产品维度会被环境拆碎。
- 同一产品内部的 CLI / ACP / API / eval 用 `feature` 区分，不要一个 surface 建一个 project。
- 如果两个子产品需要独立核算成本，才拆成两个 project；否则保持一个产品一个 project。

**共享 project 只用于沙箱。** `tier0-local` 这类共享项目可以继续做本地试验，但不能拿来做产品级归因；否则账本只能看到“tier0-local”，看不到具体产品。

**迁移动作：**

1. 盘点每个实际使用 hub 的产品，确认它现在用的是哪个 project token。
2. 没有独立 project 的产品，新建 project（slug 用产品名，display_name 用产品显示名）。
3. 给新 project 分配它实际需要的模型 / alias。
4. 为新 project 签发 token，替换该产品环境变量里的 `MODEL_HUB_TOKEN`；旧 token 保留一个切换窗口后禁用。
5. 跑一次真实调用，确认 `/costs` 的 `by_project` 出现该产品；再检查 `usage_events.project_id` 是否落到新 project。
6. `tier0-local` 只保留沙箱用途；不要把产品流量继续指向它。

**如果坚持“多个产品共用一个 project”**：只能在上报体里加 `product` 字段，但该字段是客户端自报的，不能作为可信来源；必须由 hub 侧维护 `project -> product` 的映射，或给每个产品单独签发 token。前者要改 schema 和 UI，后者就是上面的“一产品一 project”，所以 v1 不选前者。

### 4.2 两层数据：调用明细 + 问答汇总

行业里的通用做法不是“每次问答一行”，而是三层：

| 层级 | 含义 | 典型 ID | 例子 |
|---|---|---|---|
| Session / 对话 | 一段多轮对话 | `session_id` | 一个 CLI 进程里的连续对话；一个网页聊天 thread |
| Trace / 一次问答 | 用户一次提问 → 最终回答的完整过程 | `trace_id` | 用户问“帮我改这段代码”，auriga 规划、调工具、生成最终答案 |
| Generation / 一次模型调用 | 一次真正发到厂商的模型请求 | `span_id` | 第 1 次规划调用、第 2 次工具结果总结、最后一次成稿 |

行业产品基本都按这个层级组织：Langfuse 把 trace 定义为“一次用户提问到最终回答”，observations 是一次次 LLM / tool 步骤，sessions 再把多轮 trace 串起来；OpenTelemetry 的 GenAI 观测也是顶层 `invoke_agent` trace，下面挂多个 `chat` span 和 `execute_tool` span。参见 [Langfuse 数据模型](https://langfuse.com/docs/observability/data-model)、[Langfuse trace 实践](https://langfuse.com/docs/observability/best-practices)、[OpenTelemetry GenAI 观测](https://opentelemetry.io/blog/2026/genai-observability/)。

所以你的理解基本对，但要加一个限定：

- 普通闲聊可能只有 1 次模型调用。
- 带工具调用、代码执行、检索、子 agent 的问答，通常是多次模型调用。
- 重试、fallback、多模型投票还会额外增加调用。
- 因此“一次问答”是 `trace`，“一次模型调用”是 `span`；**trace 是明细的汇总，不是第二条计费记录**。

#### 4.2.1 明细表要补的字段

`usage_events` 继续一行代表一次模型调用，补这些关联字段：

| 字段 | 必填 | 说明 |
|---|---|---|
| `trace_id` | 是 | 一次问答 / 一次 agent run 的 ID |
| `span_id` | 是 | 本次模型调用的唯一 ID |
| `parent_span_id` | 否 | 父 span；用于表达“这次调用是某个 agent/tool 步骤的子步骤” |
| `attempt` | 否 | 同一逻辑调用的第几次尝试；重试 / fallback 递增 |
| `session_id` | 否 | 多轮对话 ID；同一段对话共享 |
| `turn_index` | 否 | 对话中的第几轮，从 1 开始 |
| `span_type` | 否 | v1.5 固定为 `generation`；tool / retrieval / agent 等非模型 span 以后放独立 `trace_spans`，不写 usage 账本 |

`trace_id` 必须由调用方在“用户提问开始时”生成，并在这次问答的所有模型调用里复用；不能每个模型调用随机生成一个，否则无法汇总。

#### 4.2.2 问答汇总表

建议定义一个 **派生汇总读模型** `usage_traces`（可以先做成查询 / 视图，稳定后再物化），一行代表一次问答。它不是独立账本，而是从 `usage_events` 汇总出来的读模型；对账时以明细为准。

| 字段 | 说明 |
|---|---|
| `trace_id` | 主键，一次问答 |
| `session_id` | 所属对话，可空 |
| `turn_index` | 对话中的轮次，可空 |
| `project_id` | 产品 / 项目；由 token 决定 |
| `started_at` / `ended_at` | 问答开始 / 最终回答或失败的时间 |
| `status` | `ok` / `error` / `aborted` |
| `model_calls` | 这次问答里实际发生的模型调用次数 |
| `tool_calls` | 工具调用次数；需要调用方在 trace 结束时上报 |
| `input_tokens` / `output_tokens` | 所有 generation 明细之和 |
| `cache_read_tokens` / `reasoning_tokens` | 所有 generation 明细之和 |
| `quantity` | 非 token 模态的计量之和 |
| `cost_micros` | 所有明细 `cost_micros` 之和 |
| `models` | 这次问答用到的模型列表（JSON） |
| `features` | 这次问答涉及的调用面列表（JSON） |
| `error_count` | 失败调用数，用于区分“最终成功但中途重试” |

关键规则：**汇总只累加叶子 generation 的 usage，不能把父 agent 的汇总再和子 generation 相加。** 否则同一批 token 会被算两次；阿里云的 LLM trace 规范也明确要求 agent 聚合 usage 必须去重，不能简单累加父子 span。参见 [LLM 应用语义规范](https://help.aliyun.com/zh/cms/cloudmonitor-2-0/developer-reference/llm-trace-field-definition-description-2)。

#### 4.2.3 auriga 的映射

以 auriga CLI 为例：

```text
session_id = 一次 CLI 会话（进程或连续对话）
trace_id   = 用户按一次回车后的一次问答
span_id    = 这次问答中的一次模型请求
```

如果用户问“帮我重构这个文件”，auriga 实际可能发生：

```text
trace t1
├─ span s1  generation  规划 / 读文件
├─ span s2  tool        读文件（可选，不计 token）
├─ span s3  generation  生成修改
├─ span s4  tool        写文件（可选，不计 token）
└─ span s5  generation  总结 / 最终回答
```

看板上：

- 问答列表看到的是 `t1`：总 input/output token、总 cost、模型调用次数、耗时、状态。
- 点进 `t1` 看到的是 `s1`、`s3`、`s5` 的明细，以及每次调用的模型、token、成本、状态。
- 如果 `s3` 触发 fallback，`s3` 里记 `degraded=true`，但 `t1` 的总成本按实际执行的 fallback 汇总。

#### 4.2.4 两种落地方式

| 方式 | 做法 | 适用 |
|---|---|---|
| A. 只加 `trace_id`，读时聚合 | 每条 usage event 带 `trace_id`；hub 查询时 `GROUP BY trace_id` 得到问答汇总 | v1.5 最小改动；不需要 trace 开始/结束事件 |
| B. 增加 trace 生命周期 | 调用方在问答开始/结束时 `POST /pub/v1/usage/traces`；hub 写 `usage_traces` 汇总，明细仍写 `usage_events` | 需要准确耗时、状态、工具调用次数；推荐作为完整方案 |

建议顺序：先做 A 拿到“按问答看 token / 成本”，再做 B 补“耗时、状态、工具调用次数”。不要一开始就把 trace 汇总当成独立计费行，否则很容易和明细重复。

## 5. 事件契约

> 下面是最小 v1 的单次调用事件；支持“一次问答”汇总所需的 `trace_id` / `span_id` / `session_id` 等字段见 §4.2.1，属于 v1.5 迁移，不要求现在所有调用方一次到位。

### 5.1 必填字段

| 字段 | 说明 |
|---|---|
| `project` | 项目 slug；hub 以 token 为准，body 仅作契约兼容 |
| `feature` | 调用面标签，必须在 `USAGE_FEATURES` 白名单内（见 `apps/hub/src/reporting-schemas.ts` 与 `contracts/schemas/usage-request.json`）；建议 `<surface>.<operation>`，别名（如 `noul`）不是 feature，临时验证值（`pricing-verify` 等）不在白名单，会返回 400 |
| `billing_source` | `builtin`（hub 分配、owner 付费）或 `org_own`（org 自持 key，只计量不计费）。`byok` 是**产品侧**概念：key 留在产品侧、不上报 hub 的调用不产生事件 |
| `provider` | 厂商标识（slug），由 `/pub/v1/models` 投影下发；兜底顺序为投影 `provider` → `adapter.dialect` → `model`。v1 之前没有投影字段，回退到 model 名导致 `provider == model` 的历史脏行 |
| `model` | 实际执行的模型名 |
| `http_status` | 厂商 HTTP 状态；失败调用也要记 |
| `cached` | 是否命中缓存；没有缓存语义时填 `false` |
| `ts` | 调用发生时间，ISO-8601 带时区 |

### 5.2 选填字段

| 字段 | 说明 |
|---|---|
| `assignment_id` | hub 的 `asn_...`；带上才能按 assignment 算成本 |
| `input_tokens` / `output_tokens` | 厂商返回的 token；缺失时填 0，不要估算 |
| `cache_read_tokens` | 缓存读取 token；缺失时 0 |
| `reasoning_tokens` | 推理 token；计入 output 计费，单独展示 |
| `quantity` | 非 token 模态的计费单位：图片张数、视频秒数、音频字符数等 |
| `degraded` | 发生预算 fallback 时为 `true` |
| `position_id` / `department_id` / `task_id` | 组织维度归因，可选 |

### 5.3 示例

auriga CLI 一次成功调用：

```json
{
  "project": "auriga",
  "feature": "cli.chat",
  "billing_source": "builtin",
  "provider": "ark",
  "model": "ark-code-latest",
  "assignment_id": "asn_...",
  "input_tokens": 1200,
  "output_tokens": 340,
  "cache_read_tokens": 0,
  "reasoning_tokens": 120,
  "http_status": 200,
  "cached": false,
  "degraded": false,
  "ts": "2026-12-06T12:00:00.000Z"
}
```

一次预算 fallback：

```json
{
  "project": "auriga",
  "feature": "cli.chat",
  "billing_source": "builtin",
  "provider": "ark",
  "model": "doubao-seed-evolving",
  "assignment_id": "asn_...",
  "input_tokens": 1200,
  "output_tokens": 300,
  "reasoning_tokens": 0,
  "http_status": 200,
  "cached": false,
  "degraded": true,
  "ts": "2026-12-06T12:00:00.000Z"
}
```

### 5.4 语义

- **一次厂商尝试一行。** 流式调用只在最终 usage 帧到达后写一行；不要每个 chunk 写一行。
- **失败也写。** 请求已到达厂商但返回 4xx/5xx，写一行，tokens 为 0，`http_status` 记错误；本地参数校验失败、未发出请求的调用不写。
- **没有 usage 就写 0。** 不要用字符数或猜测值冒充 token；`cost_micros` 由 hub 根据 assignment pricing 计算。
- **历史 provider 脏行不回填。** 投影补上 `provider` 之前写入的行里，`provider == model` 共 642 行（2026-12-06 实测）。这些行多数没有 `assignment_id`，无法可靠反查厂商，按 model 名前缀猜会引入更隐蔽的错；因此只保证新写入正确，不做回填。按厂商聚合时以时间点区分口径。
- **org_own 只计量不计费。** `billing_source=org_own` 时 hub 保留 token 数，但 `cost_micros` 为 null。产品侧自带 key 的调用按约定不上报，因此不使用这个桶。
- **不写正文。** 不发送 prompt、completion、工具参数、文件路径、用户标识。

## 6. 调用方接入方案

### 6.1 三条路径

| 路径 | 适用对象 | 调用方改动 | 评价 |
|---|---|---|---|
| A. model-kit 高层方法 | 新 TS 产品；commerce、commerce-os、job-agent、zeus 等 | 升级 kit，使用 `chat` / `stream` / `embed` / `image` / `video` / `tts` / `asr`，按需传 `feature` | 推荐；上报、预算、目录解析一体 |
| B. 薄 reporter | 自定义适配器、已有自己的模型层：auriga、agent-world、zeus 自定义后端 | 每次调用后调用 `reportUsage` / `postUsage`；约一个函数 + 一个测试 | 推荐给 auriga；不强迫重写模型层 |
| C. hub 代理 | 完全不能改代码的第三方产品 | 把 base_url 指向 hub；hub 透传并记账 | 架构级改动，v1 不做 |

### 6.2 各产品需要改什么

| 产品 | 现状 | v1 动作 |
|---|---|---|
| commerce / commerce-os | 走 model-kit | 升级到包含完整上报字段的 kit 版本；确认调用走 kit 而不是绕过 |
| job-agent | kit + 自定义 `reportUsage` | 升级 kit；自定义包装补齐 cache/reasoning；确认 `project` token 独立 |
| zeus | kit + `reportUsageInBackground` | 升级 kit；决策后端补 cache/reasoning；确认 `feature` 稳定 |
| agent-world | 自定义 `usage-report.ts` | 迁移到共享 reporter，或至少对齐字段；保留 quantity |
| auriga | 自定义 `ModelHubAdapter`，无上报 | 新增 reporter；补流式 usage、cache/reasoning 解析；这是本次的主要调用方改动 |
| Python 产品 | `clients/python` 有 `report_usage` 原语 | 加一个装饰器/上下文包装，在请求结束后自动调用；不要每个业务点手写 |
| 其他语言 | 直接 fetch | 按第 5 节契约实现一个 30 行左右的 HTTP reporter；或等代理方案 |

### 6.3 auriga 的具体接法

auriga 不适合直接换成完整 model-kit：model-kit 当前没有 tool calling / ACP 所需的工具循环，而 auriga 的 `OpenAIAdapter` 已经处理 `tool_calls`、流式、超时和 `lastUsage`。因此建议：

1. 在 `src/model/hub.ts` 的 `ModelHubAdapter` 中保留目录里的 `assignment_id`、`model`、`alias`，不要只保留 `baseUrl/apiKey/model`。
2. 在 `generate` / `generateStream` 完成后读取 `inner.lastUsage`，调用共享 reporter；`feature` 由入口传入：
   - CLI 单次执行：`cli.chat`
   - ACP 会话：`acp.prompt`
   - eval / 评测：`eval.judge`
3. 流式请求加 `stream_options: { include_usage: true }`；如果 Ark 拒绝该字段，做一次能力回退并记录一次 warning，后续请求不再发送。
4. 扩展 auriga 的 `TokenUsage`：除 `promptTokens/completionTokens/totalTokens` 外，解析 `prompt_tokens_details.cached_tokens` 与 `completion_tokens_details.reasoning_tokens`；没有就填 0。
5. 失败路径也上报：捕获非 2xx / 网络错误，写 `http_status` 和 0 token；不要因为上报失败影响主流程。
6. 保留 `ModelHubAdapter` 的目录解析逻辑，不引入 model-kit 的预算/目录生命周期，避免两套缓存互相打架。

### 6.4 共享 reporter 的形态

建议在 model-kit 增加子路径导出：

```ts
import {
  createUsageReporter,
  type UsageEvent,
} from '@bayjf/model-kit/reporter';

const reporter = createUsageReporter({
  hubUrl,
  token,
  project: 'auriga',
  feature: 'cli.chat',
});

reporter.report({
  billingSource: 'builtin',
  provider: 'ark',
  model: 'ark-code-latest',
  assignmentId: 'asn_...',
  inputTokens: 1200,
  outputTokens: 340,
  cacheReadTokens: 0,
  reasoningTokens: 120,
  httpStatus: 200,
});
```

要求：

- `report()` 是 fire-and-forget，不 throw、不阻塞主调用。
- 内部复用现有 `postUsage` 的 wire shape，避免每个产品各写一份 snake_case 映射。
- 允许注入 `fetch` 和 `onError`，便于测试与日志。
- 不在 reporter 里读环境变量；配置由调用方显式传入，避免隐式行为。

## 7. hub 侧需要补什么

### 7.1 不需要新表的部分

现有 `usage_events` 已覆盖 v1 的核心字段，因此 v1 **不需要数据库迁移**。需要补的是读面和目录投影：

1. `GET /api/admin/costs` 增加 `by_feature` 聚合（calls、input/output/cache/reasoning tokens、quantity、cost），成本页增加“按调用面”表。**已实现**：响应字段 `by_feature`，按 builtin 成本降序。
2. `/pub/v1/models` 的 `ProjectedModel` 增加 `provider`（厂商 slug/名称）。**已实现**：`provider` 取 `preset_id ?? name`，小写化并把非字母数字折叠成 `-`（`Ark Plan · Voice` → `ark-plan-voice`）。投影形状变化由 `PROJECTION_SCHEMA_VERSION` 触发一次 revision bump，避免客户端按 revision 缓存旧结构。
3. `POST /pub/v1/usage` 保持现有行为：token 鉴权、assignment 归属校验、服务端算价、预算水位。可以补一个请求体 `project` 与 token 项目不一致时的 warning（不拒绝，保持兼容）。

### 7.2 v1.5：问答汇总（需要迁移）

要支持“一次问答”的汇总，v1 的扁平事件不够，需要一次 schema 迁移：

1. `usage_events` 增加 `trace_id`、`span_id`、`parent_span_id`、`attempt`、`session_id`、`turn_index`、`span_type`；旧行这些列留 NULL。
2. 定义 `usage_traces` 派生读模型（先视图，稳定后再物化），按 `trace_id` 唯一；不把汇总行当第二条计费记录。
3. 查询面增加：
   - `GET /api/admin/usage/traces`：按项目 / 时间 / 状态筛选问答列表，返回总 token、总成本、模型调用次数、耗时。
   - `GET /api/admin/usage/traces/:traceId`：返回该问答的明细事件列表，支持按 span 展开。
   - 项目侧可加 `GET /pub/v1/usage/traces/:traceId`，只允许查自己项目。
4. 先做“读时聚合”（`GROUP BY trace_id`），再考虑物化 `usage_traces`；不要同时维护两套不一致的汇总逻辑。

### 7.3 v2 才考虑的部分

| 能力 | 为什么 v2 |
|---|---|
| `event_id` + 唯一索引 | 当前 append-only 没有幂等键；客户端重试会重复计费。v1 明确“不重试、可能丢” |
| `latency_ms` / `ttft_ms` | 行业常见，但需要客户端计时和 schema 变更 |
| `requested_alias` | 区分“请求的别名”与“实际 fallback 模型”；当前用 `degraded` + 实际 model 已能大致还原 |
| 本地 spool / 重试 | hub 短暂不可用时避免丢事件；需要幂等键配合，不能先做重试 |
| 独立 `trace_spans` 表 | 记录 tool / retrieval / agent 等非模型 span，支持完整 trace 树；v1.5 先只汇总模型调用 |

## 8. 可靠性与边界

- **投递语义：** v1 是 best-effort，一次调用一次 POST，不重试；失败只记录 warning，不影响主流程。因此 hub 账本可能少于真实调用，适合“看趋势、做成本归因”，不适合作为唯一计费凭证。
- **重复风险：** 没有 `event_id` 时，任何自动重试都可能重复。v1 明确禁止自动重试；v2 加幂等键后再开重试。
- **流式 usage：** OpenAI 兼容流式响应只有带 `stream_options.include_usage=true` 才会在最后返回 usage。调用方必须开启并解析最后一个 usage 帧；否则只能记 0，不能估算。
- **成本为空：** 没有 `assignment_id`、assignment 没有 pricing、或 `billing_source=byok` 时，`cost_micros` 为 null；token 仍然记账。Plan 类模型（如 `doubao-seed-evolving`）pricing 为空时也会出现“有 token、无成本”，需要单独补价格或标记为 plan。
- **来源混淆：** 共用 project token 会让多个产品记到同一个 project。要看到 auriga，必须给 auriga 独立 token；这是产品治理动作，不是代码能自动推断的。
- **性能：** reporter 在后台发 HTTP，不进入主调用 await；高频调用下应复用连接，避免每次新建连接。v1 不做批量合并，保持一行一调用，便于对账。

## 9. 实施顺序

### Phase 1：契约与共享 reporter（model-hub）

- 新增 `@bayjf/model-kit/reporter` 子路径导出，复用 `postUsage`。
- 补 `createUsageReporter`、`UsageEvent` 类型、错误回调。
- 补 `provider` 投影字段。
- 测试：wire shape、fire-and-forget、错误不抛出、字段映射。

### Phase 2：model-kit 字段补齐

- Hub 已启用 `feature` 白名单；未传 feature 的 kit 调用仍会以 alias 上报，alias 不在白名单时会 400。kit 的 `feature` 参数（调用方显式传 surface）仍是 Phase 2 待补项，随 0.6.0 发布。
- 上报 `cache_read_tokens`、`reasoning_tokens`、非 token 模态 `quantity`。
- 流式失败/中断也上报；不要固定 200。
- 解析 `prompt_tokens_details.cached_tokens`、`completion_tokens_details.reasoning_tokens`。
- 测试：流式最终 usage、cache/reasoning、image/video/tts/asr quantity、失败事件。

### Phase 3：auriga 接入

- `ModelHubAdapter` 保留 assignment/model/provider 元数据。
- CLI / ACP / eval 三个入口传 `feature`。
- 开启流式 `include_usage`，补 cache/reasoning 解析。
- 测试：假 hub 捕获事件；真实 hub 跑一次 CLI，`/costs` 出现 auriga。

### Phase 4：问答汇总（v1.5）

- `usage_events` 增加 `trace_id` / `span_id` / `parent_span_id` / `attempt` / `session_id` / `turn_index`。
- auriga 每次用户提问生成一个 `trace_id`，所有模型调用复用；CLI 会话生成 `session_id`，每轮 `turn_index` 递增。
- 先做读时 `GROUP BY trace_id` 的问答列表，再决定是否物化 `usage_traces`。
- 成本页/新页面增加“按问答”视图：总 token、总成本、模型调用次数、耗时、状态；点进去看明细。
- 测试：一次问答 3 次模型调用 → 1 条问答汇总、3 条明细；汇总 token/cost 等于明细之和；fallback/retry 不重复计数。

### Phase 5：存量调用方收口

- job-agent / zeus / agent-world 的自定义 reporter 迁移到共享 reporter，或至少字段对齐。
- 每个产品使用独立 project token。
- 成本页加 `by_feature`，做一次跨产品对账。
- 各调用方补 `trace_id` / `session_id`，先保证“问答汇总”可用，再补工具调用明细。

### Phase 6（可选）：可靠性与完整追踪

- `event_id` 幂等、重试、spool。
- `latency_ms` / `ttft_ms`。
- 独立 `trace_spans` 表记录 tool / retrieval / agent span，支持完整 trace 树。
- 如果确实有不能改代码的第三方，再评估代理网关。

## 10. 验收标准

1. 跑一次 auriga CLI 调用，hub `usage_events` 新增一行：`project=auriga`、`feature=cli.chat`、`model=ark-code-latest`、`assignment_id=asn_...`、input/output tokens 与 `auriga -p --json` 的 usage 一致。
2. `GET /api/admin/costs` 的 `by_project` 出现 auriga；`by_feature` 出现 `cli.chat`；cost 对 builtin 调用大于 0。
3. `GET /pub/v1/usage/summary` 的 `code` assignment `spent_micros` 随调用增加。
4. 一次 fallback 调用：`degraded=true`，`assignment_id` / `model` 是实际 fallback，不是 primary。
5. 一次 4xx/5xx：产生事件，tokens 为 0，`http_status` 为错误码；主流程不被上报失败阻断。
6. BYOK 调用：tokens 有值，`cost_micros` 为 null；不进入 owner 成本。
7. 一次问答触发 3 次模型调用：问答视图只有 1 条 trace 汇总，`model_calls=3`；点进去有 3 条明细；汇总 token / cost 等于 3 条明细之和。
8. 一次问答里发生 retry / fallback：明细按实际尝试记录，trace 汇总不重复累加；fallback 明细 `degraded=true`。
9. 审计：事件中无 prompt/completion/文件路径/用户标识。

## 11. 待拍板

1. **v1 是否坚持“不重试、可能丢”**：推荐是；先让数据可见，再补幂等与重试。
2. **是否给每个产品独立 project token**：推荐是；否则“来源”只能到共享项目，不能到 auriga。
3. **auriga 是否只接薄 reporter**：推荐是；完整 model-kit 目前没有 tool calling，强行替换会扩大改动面。
4. **是否在 v1 加 `by_feature` 看板**：推荐是；否则 feature 只在 CSV 里，日常看不到。
5. **`provider` 投影字段是否本期补**：推荐是；否则客户端只能用 adapter dialect 猜厂商，跨厂商报表不准。
6. **问答汇总先做哪一层**：推荐 v1.5 先做 `trace_id` + 读时聚合，够看“一轮问答的总 token / 成本”；耗时、状态、工具调用次数和完整 trace 树后置。
