# Usage 完整性实测报告（2026-12-07）

> 目的：回答「模型的 token 用量能不能被完整记下来」。
> 方式：以 auriga 为联调产品，走真实调用链路（auriga → provider → 上报 hub），逐场景核对 `usage_events` 增量。
> 环境：本机 `127.0.0.1:8791`，hub 容器 healthy；`@bayjf/model-kit@0.5.0`；auriga project `prj_fda5c90c64823aca39c48ef4e6db16e7`。

## 结论

**一次模型调用 = 一行 `usage_events`。成功/失败、输入/输出/缓存/推理 token、成本、HTTP 状态、场景标签全部落库，多轮调用逐轮记账，实测 1:1 无丢失、无重复。**

首次实测发现 4 个缺口，**同日已全部修复并复测通过**（见 §九）；缺口全部在 auriga 侧，hub 侧能力本来就有：

| # | 缺口 | 状态 |
|---|---|---|
| G1 | 调用失败（provider 5xx / 超时 / 网络断）产品侧完全不上报 | **已修**：`reportFailure` 按真实状态码补记；5xx=503、超时=499、传输层=0，未发出请求=不记 |
| G2 | `cache_read_tokens` 恒 0 | **已修**：解析 `prompt_tokens_details.cached_tokens`，实测 6968 / 7424 |
| G3 | `reasoning_tokens` 恒 null | **已修**：解析 `completion_tokens_details.reasoning_tokens`，实测 15 / 51 |
| G4 | `feature` 恒 `"chat"` | **已修**：`AURIGA_USAGE_FEATURE` 可配，eval 子进程自动传 `eval`，实测 `chat` 与 `dream` 两值落库 |

下面 §一–§八 是首次实测（修复前）的原始记录，保留以便对照；§九 是修复后的复测。

| # | 缺口 | 影响 | 归属 |
|---|---|---|---|
| G1 | 调用失败（provider 5xx / 超时 / 网络断）产品侧完全不上报 | 失败请求的 token 与成本丢失 | auriga（kit 未用起来） |
| G2 | `cache_read_tokens` 恒 0 | 缓存命中省下的成本无法核算 | auriga（不解析 `prompt_tokens_details.cached_tokens`） |
| G3 | `reasoning_tokens` 恒 null | 推理模型思考 token 不可见 | auriga（不解析 `completion_tokens_details.reasoning_tokens`） |
| G4 | `feature` 恒 `"chat"` | 无法按场景拆分用量 | auriga（硬编码） |

hub 侧四项能力**都已具备**：`/pub/v1/usage` 接受 `http_status=500`、接受 `cache_read_tokens`、接受 `reasoning_tokens`、接受任意 `feature`（实测见 T4）。**缺口全部在产品侧，不在 hub。**

## 一、测试环境与口径

- hub：`http://127.0.0.1:8791`，容器 `model-hub`，healthy
- 库：`/data/model-hub.db`，表 `usage_events`
- 产品：auriga CLI 非交互模式 `node dist/cli.js -p "<prompt>" --max-turns N`
- auriga 模型配置：`~/.auriga/model.json` → `code`（`ark-code-latest`）+ `evolving`（`doubao-seed-evolving`）
- **增量口径**：每次测试前记录 `max(rowid)`，测试后只取 `rowid > 标记` 的行。**不用时间窗口**（原因见 §八）

## 二、测试矩阵

| 编号 | 场景 | 命令 | 预期 | 实测 | 判定 |
|---|---|---|---|---|---|
| T1 | 单轮成功 | `-p "Count from 1 to 3..." --max-turns 1` | 1 行 | 1 行 | 通过 |
| T2 | 多轮成功（3 次模型调用） | `-p "Use the shell tool..." --max-turns 3` | 3 行 | 3 行 | 通过 |
| T3 | 模型解析失败（无请求发出） | `-p "hi" --model nope-model` | 0 行 | 0 行 | 符合预期 |
| T4 | hub 是否接受失败状态与细分字段 | `curl POST /pub/v1/usage`（`http_status=500`） | 200 + 落库 | 200 + 落库，`cost_micros=null` | 通过 |
| T5 | 缓存/推理字段是否有值 | T1/T2 全部行 | >0 / 非 null | 全 0 / 全 null | **不通过（G2/G3）** |

## 三、逐项实测记录

### T1 单轮成功

```
调用：Count from 1 to 3, comma separated, nothing else.  (--max-turns 1)
输出：1, 2, 3    exit=0
新增：1 行
{"rowid":708,"id":"use_7167487b7303e00770bbd1bffef239c3","feature":"chat",
 "provider":"ark-plan","model":"ark-code-latest","input_tokens":7420,
 "output_tokens":38,"cache_read_tokens":0,"http_status":200,
 "cost_micros":19120,"created_at":"2026-12-06T17:32:32.243Z"}
```

token、成本、状态、时间齐全，`provider` 为真实 vendor slug `ark-plan`（历史脏数据问题已修，见 §四）。

### T2 多轮成功

```
调用：Use the shell tool to list files in the current directory...  (--max-turns 3)
结果：turns=3，exit=1（达到 max_turns 停止，非错误）
新增：3 行
{"rowid":709,"input_tokens":7426,"output_tokens":500,"cost_micros":26065,"created_at":"2026-12-06T17:33:03.594Z"}
{"rowid":710,"input_tokens":7526,"output_tokens":85, "cost_micros":20090,"created_at":"2026-12-06T17:33:07.167Z"}
{"rowid":711,"input_tokens":7574,"output_tokens":81, "cost_micros":20150,"created_at":"2026-12-06T17:33:09.430Z"}
```

3 次模型调用对应 3 行，逐轮记账；input 随上下文累积递增（7426 → 7526 → 7574），符合预期。`rowid=709` 的 `output_tokens=500` 是单轮输出上限截断。

### T3 解析失败

```
调用：-p "hi" --max-turns 1 --model nope-model
错误：ResolutionError: no model resolved for alias 'nope-model'
新增：0 行
```

未发出模型请求，无 token 可记，0 行正确。**但同一逻辑也覆盖了 provider 5xx / 超时**：`kit.ts` 的 `report()` 只在 `generate`/`generateStream` 正常返回后调用，异常路径走不到 —— 这就是 G1。

### T4 hub 侧能力边界

直接向 `/pub/v1/usage` 发一条失败状态记录：

```
POST /pub/v1/usage   {"feature":"failure_probe","http_status":500,
                      "input_tokens":120,"output_tokens":0,"cached":false,"degraded":false,...}
返回：http=200  {"accepted":true}
落库：{"id":"use_a216eace4a279c2ab478f99155e5334f","feature":"failure_probe",
       "http_status":500,"input_tokens":120,"cost_micros":null}
```

结论：**hub 能记失败请求，并按 `cost_micros=null` 不计费**。产品侧只要在 catch 分支补一次 `report(status)` 即可闭环。

同一轮还验证了 schema 的严格性：漏传 `cached` 会返回 `400 validation_error: cached: Invalid input: expected boolean, received undefined` —— 所以补失败上报时必须带 `cached`/`degraded`。

### T5 缓存与推理字段

当日 52 行中，**51 行 `cache_read_tokens=0` 且 `reasoning_tokens is null`**，唯一非零行是 T4 手写的探针（也只写了 input）。

代码侧根因在 auriga `src/model/usage.ts` 的 `parseUsage`：

```ts
// 只认这三个字段
prompt_tokens | promptTokens | input_tokens
completion_tokens | completionTokens | output_tokens
total_tokens | totalTokens
// 不读 prompt_tokens_details.cached_tokens
// 不读 completion_tokens_details.reasoning_tokens
```

kit 侧 `reporter.ts` 的 `cacheReadTokens` / `reasoningTokens` 是现成的（`?? 0` / `?? null`），auriga 只是没传。

## 四、当日数据总览（2026-12-06 起）

```
auriga 当日：52 次调用 / input 336,679 / output 5,171 / cost 918,900 micros (≈0.919 元)
全库当日：  52 次（全部来自 auriga，其他产品未接）
```

按 `(provider, model)` 分组：

| provider | model | 次数 | input | output | 说明 |
|---|---|---|---|---|---|
| `ark-code-latest` | `ark-code-latest` | 43 | 284,364 | 4,402 | **历史脏数据**：provider 字段误填成模型名 |
| `ark-plan` | `ark-code-latest` | 8 | 52,195 | 769 | 新数据，provider 正确 |
| `ark` | `ark-code-latest` | 1 | 120 | 0 | T4 探针 |

43 行 `provider == model` 是 kit 已知历史 bug（`reporter.ts` 有注释），0.5.0 已修，新数据不再产生。**做供应商维度统计时必须先过滤这批历史行，否则聚合失真。**

## 五、缺口清单与修复建议

### P0 — 失败请求上报（G1）

auriga `src/model/kit.ts`：在 `generate` / `generateStream` 的 catch 分支补 `report(httpStatus)`，`httpStatus` 取实际响应码（4xx/5xx），网络异常用 `0` 或 `499`。注意 `cached`/`degraded` 必填。

工作量约 20 行，是四项里唯一影响「成本核算完整性」的。

### P1 — 缓存与推理 token（G2/G3）

auriga `src/model/usage.ts` 的 `parseUsage` 增加两个字段解析，`kit.ts` 透传给 `reportUsage`：

```
prompt_tokens_details.cached_tokens      → cacheReadTokens
completion_tokens_details.reasoning_tokens → reasoningTokens
```

**前置未知**：`ark-code-latest` 是否真的返回这两个字段尚未验证（需要抓一次原始响应或临时打日志）。如果 provider 不返回，补了也是 0，需要在报告里注明「provider 不支持」。

### P2 — feature 可配（G4）

auriga 的 `report()` 里 `feature: "chat"` 改成从调用点传入（如 `chat` / `dream` / `eval`）。

### 非缺口（明确不修）

- T3 的 0 行：请求根本没发出，无 token 可记，正确行为。
- `cost_micros=null` 的失败行：按 hub 现有语义不计费，正确。

## 六、复现命令

```bash
# 1. 记录增量起点
docker exec model-hub node --experimental-sqlite -e "const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync('/data/model-hub.db',{readOnly:true});console.log(db.prepare('select max(rowid) m from usage_events').get().m);db.close();"

# 2. 跑一次 auriga（改过源码要先 npm run build）
cd ~/000mycodes/auriga && export PATH=/tmp/node-v24.22.2-darwin-arm64/bin:$PATH
node dist/cli.js -p "Count from 1 to 3, comma separated, nothing else." --max-turns 1

# 3. 查增量
docker exec model-hub node --experimental-sqlite -e "const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync('/data/model-hub.db',{readOnly:true});for(const r of db.prepare('select rowid,input_tokens,output_tokens,cost_micros,created_at from usage_events where rowid > <起点>').all())console.log(JSON.stringify(r));db.close();"
```

## 七、查询陷阱（踩过一次）

`created_at` 存的是 ISO 格式 `2026-12-06T17:32:32.243Z`（带 `T`），而 SQLite `datetime('now')` 返回 `2026-12-06 17:32:32`（空格分隔）。**字符串比较时 `'T'(0x54) > ' '(0x20)`，同一天的任意行都满足 `created_at > datetime('now','-3 minutes')`** —— 会把当天全部行捞进来，看起来像「一次调用产生 47 行」。

正确写法：

```sql
-- 统一格式后再比
where replace(created_at,'T',' ') > datetime('now','-3 minutes')
-- 或者最稳的：按 rowid 增量
where rowid > ?
```

本报告所有增量数字均用 `rowid` 口径，未使用时间窗口。

## 九、修复后复测（同日）

修复落在 auriga（`src/model/{kit,usage,openai}.ts`、`src/types.ts`、`src/cli.ts`、`src/cli/eval.ts`、`src/memory/dream.ts`、`src/analysis/model-proposal.ts`）。

### 9.1 缓存与推理 token（G2/G3）

同一 prompt 连跑两次，第二次起命中 provider 缓存：

```
rowid 713  input 7428  output 55  cache_read 6968  reasoning 39   200
rowid 714  input 7428  output 37  cache_read 7427  reasoning 21   200
```

`ark-code-latest` **确认返回** `prompt_tokens_details.cached_tokens` 与 `completion_tokens_details.reasoning_tokens` —— 首次实测留下的"provider 是否支持未知"到此有答案：支持。

### 9.2 feature 可配（G4）

```
rowid 715  feature=chat   input 7425  output 31  cache_read 6968  reasoning 15
rowid 716  feature=dream  input 7425  output 67  cache_read 7424  reasoning 51
```

第二条通过 `AURIGA_USAGE_FEATURE=dream` 指定，落库即 `dream`。`--eval` 跑评测时子进程自动带 `eval`。

### 9.3 失败上报（G1）

用一个本地探针（`/pub/v1/models` 正常、`/v1/chat/completions` 固定 503）替掉 hub 地址，跑一次真实 CLI：

```
CLI 输出：model request failed: 503 {"error":{"message":"upstream exploded"}}
上报体：  {"http_status":503,"input_tokens":0,"output_tokens":0,
          "cache_read_tokens":0,"reasoning_tokens":null,
          "cached":false,"degraded":false,"feature":"chat",...}
```

失败调用现在会记一行、`http_status=503`、不计费。状态码语义：

| 情形 | 上报状态 |
|---|---|
| provider 返回 4xx/5xx | 该状态码 |
| auriga 自身请求超时 | 499 |
| DNS/连接层失败（无 HTTP 响应） | 0 |
| 目录解析失败、协议不支持（请求没发出） | **不记**（无 token 可记，记 0 是噪声） |

### 9.4 复测判定（取代 §八）

| 维度 | 状态 |
|---|---|
| 成功调用逐次记账 | ✅ 1:1，含多轮 |
| token 数（输入/输出） | ✅ |
| 缓存 token | ✅ provider 有值即落库 |
| 推理 token | ✅ provider 有值即落库 |
| 成本 | ✅ |
| HTTP 状态 | ✅ 成功与失败都记 |
| 场景维度（feature） | ✅ chat / dream / eval 可配 |
| 多产品隔离 | ✅ 按 `project_id` |

**一句话：现在正常对话、异常、缓存、推理、场景五个维度都是完整的。**

### 9.5 验证门

| 项 | 结果 |
|---|---|
| auriga `tsc --noEmit` / `tsc -p tsconfig.build.json` | 0 error |
| auriga `vitest run` | 714 passed（80 files） |
| 新增单测 | 失败上报 503、未发出请求不记、cache/reasoning 透传、parseUsage 两字段、addUsage 累加 |

## 八、对「完整」的判定

| 维度 | 状态 |
|---|---|
| 成功调用逐次记账 | ✅ 完整（1:1，含多轮） |
| token 数（输入/输出） | ✅ 完整 |
| 成本 | ✅ 完整 |
| HTTP 状态 | ✅ 成功路径；❌ 失败路径缺失（G1） |
| 多产品隔离 | ✅ 按 `project_id` 隔离 |
| 缓存 token | ❌ 恒 0（G2） |
| 推理 token | ❌ 恒 null（G3） |
| 场景维度（feature） | ❌ 恒 chat（G4） |
| 失败请求成本 | ❌ 不记（G1） |

**一句话：正常对话的账是准的；异常和缓存这两块目前是黑洞。**
