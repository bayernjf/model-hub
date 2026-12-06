# Tier 0 统一接入规范（model-hub 作为唯一控制面）

- **状态**：依赖形态已统一（2026-12-07）；身份接入按本表逐个推进
- **目标**：Tier 0 所有产品在"模型调用"与"用户身份"两件事上只认 model-hub，产品侧不再各写一套
- **权威设计**：`bayjf/docs/tier0/Tier0-model-hub接入策略与统一身份决策-2026-12-06.md`

## 一、两条统一线

| 线 | 统一到什么 | 完成度 |
|---|---|---|
| A. 依赖形态 | npm 一律 `@bayjf/model-kit@^0.5.0`；Python 一律 `model-hub-client` | npm 4/4，Python 2/2 未发包 |
| B. 身份接入 | 一律走 hub 的 `/pub/v1/auth/*` + `/auth/authorize` | 1/6 已接（auriga CLI） |

## 二、A 线：依赖形态

### npm 项目（已全部落地）

```jsonc
// package.json
"dependencies": {
  "@bayjf/model-kit": "^0.5.0"
}
```

```ts
import { initModelKit } from '@bayjf/model-kit';        // 主入口，35 个导出
import { createSsoClient } from '@bayjf/model-kit/auth'; // 身份子路径，5 个导出
```

- 包是 **ESM-only**：`require()` 会报 `ERR_PACKAGE_PATH_NOT_EXPORTED`，CJS 侧必须 `await import()`。
- 不要再写 `file:../model-hub/packages/model-kit`、`git+...#path:/packages/model-kit` 或 vendor tarball——这三种都要求并排 clone 或手工升级，CI 里不成立。
- 本地要联动改 kit：`npm link` 或临时改 `file:`，**不要提交**回仓库。

本轮已迁：

| 仓 | 旧坐标 | 新坐标 | commit |
|---|---|---|---|
| auriga | `file:../model-hub/packages/model-kit` | `^0.5.0` | `a62fd02` |
| zeus | 同上 | `^0.5.0` | `6e87c39` |
| commerce（根 + commerce-os） | `file:…` | `^0.5.0` | `5a2650a` |
| agent-world（packages/server） | `git+…@6a4b228&path:/packages/model-kit` | `^0.5.0` | `1c6fd83c` |

验证：auriga 706/707（1 条 `eval-repo` 为改动前就红的基线）、zeus 3053、commerce 735、agent-world server 1565。

### Python 项目（未统一，缺发布）

| 仓 | 当前坐标 | 问题 |
|---|---|---|
| atlas | `git = model-hub.git, tag = "v0.2.0", subdirectory = "clients/python"` | 锁定旧 tag |
| loom | `path = "../../model-hub/clients/python", editable = true` | 必须并排 clone |

`model-hub-client` 版本 0.2.0，**未发 PyPI**，且 `model_hub_client/` 只有 `client.py` / `cache.py`，
**没有 auth 模块**（无 PKCE、无 authorize）。所以 Python 产品目前只能消费模型能力，接不了统一身份。

统一 Python 侧需要三步：补 auth 模块 → 发 PyPI（或打 `python-client-v0.3.0` tag）→ 两仓改坐标。

## 三、B 线：身份接入

### 分工（已拍板，不重复讨论）

- hub 只提供接口与规范，**不提供 UI**；登录页、注册页、会话 cookie 都由产品自己设计。
- 一次注册全产品通，一次登录全产品免登；企业按 org 授权写进 `aud`。
- 产品侧只做三件事：跳 authorize、收 code 换 token、验 token 建本地会话。

### 三种形态

| 形态 | 代表 | 接入方式 |
|---|---|---|
| CLI | auriga、atlas、themis | `createPkcePair()` + 本地回环回调 + `createSsoClient()` |
| Web（有服务端） | commerce、agent-world、loom | 服务端 `createUserAuthMiddleware()` 保护路由；登录页跳 `/auth/authorize` |
| 服务间 | 各产品的后台任务 | 沿用 project token（`Authorization: Bearer mh_…`），不走用户身份 |

### 端点（路径写死，别猜）

```text
POST /pub/v1/auth/register     注册
POST /pub/v1/auth/login        登录
POST /pub/v1/auth/token        授权码换 token
POST /pub/v1/auth/refresh      刷新
POST /pub/v1/auth/logout       登出
GET  /pub/v1/whoami            当前身份
GET  /auth/authorize           浏览器授权页（302 到 hub 的 /signin）
```

前缀是 `/pub/v1/auth/*`，**不是** `/api/auth/*`。

### 状态表

| 产品 | 有用户面 | 现有登录体系 | 依赖 | 身份接入 | 下一步 |
|---|---|---|---|---|---|
| auriga | CLI | 无 | npm ✅ | **已通**（授权码换身份实测） | 保持 |
| commerce | ops-console（Astro 多页） | 无（只有 service-identity） | npm ✅ | 未接 | 新建 auth 模块 + 登录页 + 保护 `/app/*` |
| agent-world | apps/web | 无 | npm ✅ | 未接 | 同上 |
| loom | frontend | 有设计、未实现 | Python path | 未接 | 先补 Python client auth |
| zeus | packages/zeus-client | 未确认 | npm ✅ | 未接 | 先确认是否有登录面 |
| atlas | CLI | 无 | Python git tag | 未接 | Python client auth 后接 |
| themis | CLI | 无 | 无 LLM 调用 | 不需要 | — |
| argus | Desktop + Ops | 无 | 无 LLM 调用 | 不需要 | — |

### 每个 Web 产品接入 checklist

1. `properties`：在 hub 登记 `allowed_redirect_uris`（`PATCH /api/admin/projects/{id}` 或 `/projects` 页面）。
2. 服务端：`createUserAuthMiddleware({ clientId, clientSecret, issuer })`，把结果挂到请求上下文。
3. 登录路由：`GET /auth/login` → 生成 PKCE + state → 302 到 `{hub}/auth/authorize?...`。
4. 回调：`GET /auth/callback` → 校验 state → `POST /pub/v1/auth/token` → 写会话 cookie。
5. 退出：`POST /auth/logout` → 清本地会话（可选同时打 hub 的 logout）。
6. 已验证：未登录访问受保护路由 302；登录后 `whoami` 能拿到 user/org/aud；登出后回 302。

## 四、施工顺序

1. **commerce**（3 个子产品共用后端，接一次覆盖最广）
2. **agent-world**（web 面独立，改动面小）
3. **loom**（要等 Python client 补 auth）
4. **zeus**（先确认有没有登录面）
5. **atlas**（随 Python client）

## 五、不在本规范内

- BYOK：产品侧全包，hub 只给三份 schema 与 `model-hub-byok` Skill（未落地）。
- usage 上报：内置模型由 kit 自动上报；BYOK 不上报。
- knowledge 模块：决策为移出 hub，仍在 hub 内（§六 第 9 步未开始）。
