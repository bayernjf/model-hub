# model-hub 统一身份（真 SSO）设计

> **用途**：model-hub 作为 Tier 0 组合的**统一身份提供方（IdP）**——人的注册、登录、会话、跨产品免登。服务/agent 之间的身份仍由既有 service identity 体系承担（见 `Tier0-agent凭证统一-规范.md`），本文不覆盖。
> **来源**：2026-12-06 与 owner 讨论收敛；对应 Tier 0 待办 **T0-03**（LLM provider / model-hub 接入策略统一）。
> **状态**：设计稿，待 owner 验收后实施。
> **边界**：本文只管「人的身份」。模型凭证投影（project token → assignment）、service identity、外部 BYOK key 存储都不在本文范围。

---

## 一、定位

### 1.1 要解决的问题

当前 Tier 0 各产品的「人的登录」各自为政：

| 产品 | 现状 |
|---|---|
| agent-world | 自建账号（`POST /api/admin/users` 开通 + 一次性密码 + `must_change_password`）+ rbac + permissions + subscription |
| loom | `tenants` + `staff_api_keys` + `agent_api_keys` + `client_access_tokens` + rbac |
| atlas | 完整 IAM（accounts / passwords / throttle / session TTL / session selection / user templates / password rotation） |
| commerce | ops-console `auth.ts` / `rbac.ts` / `session.ts` / `login-throttle` |
| auriga / zeus / job-agent | 无用户登录 |

同一个自然人在 4 个产品里有 4 套账号，互不相通。

### 1.2 目标

1. **一次注册，全产品可用**——`users.email` 全局唯一，不按产品隔离。
2. **一次登录，全产品免登**——hub 中心会话 + 授权码，产品侧本地会话。
3. **登录 UI 各产品自己设计**——hub 只提供 API 与 SDK，不提供统一登录页。
4. **身份归 hub，授权留产品**——产品的 RBAC 角色、细粒度权限、业务规则不动。

### 1.3 明确不做

| 项 | 理由 |
|---|---|
| 邮箱验证 | hub 无邮件通道；Tier 0 当前口径为本地自用 |
| 自助密码重置 | 同上；走 owner CLI 脚本 |
| 手机号 / 用户名登录 | email 作为唯一标识（owner 决策，可返工） |
| OAuth2 隐式流 / 密码授予 | 只实现授权码流程 |
| 用户 token 与 service identity 合并 | service identity 已落地在跑，不动它 |
| 接管产品侧 RBAC | 身份统一 ≠ 授权统一 |

---

## 二、交互模式

### 2.1 混合架构

**中心会话（hub）+ 授权码 + 产品本地会话**。登录页始终在产品侧，免登靠 hub 的中心 cookie。

```
首次登录（在产品 A）
  用户在产品 A 自己的登录页输入 email / password
    → 产品 A 后端 POST hub /pub/v1/auth/login
    → hub 校验密码 → 签发 access/refresh token + 写中心 cookie（mh_session）
    → 产品 A 本地验签 access token → 存自己的 cookie
    → 后续请求本地验签，不依赖 hub 在线

再访问产品 B（免登，用户无感）
  产品 B 检测无本地 session
    → 302 到 hub /auth/authorize?client_id=<slug>&redirect_uri=<registered>&state=<random>
    → hub 读到中心 cookie → 不出登录页，直接 302 回 redirect_uri?code=<code>&state=<state>
    → 产品 B 后端 POST hub /pub/v1/auth/token（Bearer project token + code + redirect_uri）
    → hub 校验 code（一次性 / 60s / redirect_uri 匹配）→ 返 access/refresh token
    → 产品 B 本地验签 → 存自己的 cookie
```

### 2.2 为什么不用标准 OIDC 重定向登录页

owner 要求「UI 各个产品自己设计」。标准 OIDC 授权码流程要求未登录时重定向到 IdP 登录页，与该要求冲突。

本设计的做法：**首次登录在产品侧完成**（产品 UI 收集账密 → 调 hub login API → hub 顺带写中心 cookie），**后续跨产品免登靠 authorize 端点的中心 cookie**。登录页在产品侧，免登在 hub 侧，两者不冲突。

本地 `localhost` 跨端口天然共享 cookie；生产跨域场景靠 `authorize` 302 跳转解决，不依赖父域一致。

### 2.3 中心 cookie

| 项 | 值 |
|---|---|
| 名称 | `mh_session` |
| 内容 | `sessions.id`（不透明 id，不含用户信息） |
| 属性 | `HttpOnly; SameSite=Lax; Path=/; Secure`（生产） |
| TTL | 30 天（与 refresh token 同生命周期） |

中心 cookie 只用于 `/auth/authorize` 识别「这个人已经登录过」，不作为产品侧 API 凭证。

---

## 三、数据模型

### 3.1 新增表

```sql
-- 用户：全局唯一，不按产品隔离
CREATE TABLE users (
  id             TEXT PRIMARY KEY,              -- usr_xxx
  email          TEXT NOT NULL UNIQUE,          -- 小写归一化
  password_hash  TEXT NOT NULL,                 -- scrypt，格式见 §5.1
  kind           TEXT NOT NULL,                 -- personal | enterprise
  status         TEXT NOT NULL DEFAULT 'active',-- active | disabled
  display_name   TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);

-- 组织：企业用户对应一个 org；个人用户自动建 personal org
CREATE TABLE organizations (
  id             TEXT PRIMARY KEY,              -- org_xxx
  slug           TEXT NOT NULL UNIQUE,
  kind           TEXT NOT NULL,                 -- personal | enterprise
  display_name   TEXT,
  enabled        INTEGER NOT NULL DEFAULT 1,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);

-- 成员关系
CREATE TABLE memberships (
  id             TEXT PRIMARY KEY,              -- mem_xxx
  user_id        TEXT NOT NULL,
  org_id         TEXT NOT NULL,
  role           TEXT NOT NULL DEFAULT 'member',-- owner | admin | member
  created_at     TEXT NOT NULL,
  UNIQUE (user_id, org_id),
  FOREIGN KEY (user_id) REFERENCES users (id),
  FOREIGN KEY (org_id)  REFERENCES organizations (id)
);

-- 组织能用哪些产品（product = projects）
CREATE TABLE product_access (
  id             TEXT PRIMARY KEY,              -- pac_xxx
  org_id         TEXT NOT NULL,
  project_id     TEXT NOT NULL,
  enabled        INTEGER NOT NULL DEFAULT 1,
  created_at     TEXT NOT NULL,
  UNIQUE (org_id, project_id),
  FOREIGN KEY (org_id)      REFERENCES organizations (id),
  FOREIGN KEY (project_id)  REFERENCES projects (id)
);

-- 中心会话：refresh token 存 hash，可撤销
CREATE TABLE sessions (
  id             TEXT PRIMARY KEY,              -- ses_xxx
  user_id        TEXT NOT NULL,
  org_id         TEXT NOT NULL,
  refresh_hash   TEXT NOT NULL,                 -- SHA-256 hex
  client_id      TEXT,                          -- 发起登录的 project slug（审计用）
  ip             TEXT,
  user_agent     TEXT,
  created_at     TEXT NOT NULL,
  last_used_at   TEXT,
  expires_at     TEXT NOT NULL,
  revoked_at     TEXT,
  FOREIGN KEY (user_id) REFERENCES users (id),
  FOREIGN KEY (org_id)  REFERENCES organizations (id)
);

-- 授权码：一次性、60s
CREATE TABLE auth_codes (
  id             TEXT PRIMARY KEY,              -- cod_xxx
  code_hash      TEXT NOT NULL UNIQUE,          -- SHA-256 hex
  client_id      TEXT NOT NULL,                 -- project slug
  user_id        TEXT NOT NULL,
  org_id         TEXT NOT NULL,
  redirect_uri   TEXT NOT NULL,
  scope          TEXT,                          -- JSON array
  code_challenge TEXT,                          -- PKCE S256
  expires_at     TEXT NOT NULL,
  used_at        TEXT,
  created_at     TEXT NOT NULL
);
```

### 3.2 现有表挂 org

| 表 | 字段 | 说明 |
|---|---|---|
| `projects` | `org_id TEXT NOT NULL` | 每个产品属于一个 org |
| `providers` | `org_id TEXT` | **可为 NULL = 平台代付 key**；非 NULL = org 自有 key |
| `usage_events` | `org_id TEXT NOT NULL` | 冗余字段；append-only，无一致性风险；最大表避免 join |
| `usage_events` | `user_id TEXT` | **nullable**：产品未登录时为 NULL（见 §7.4）；用于「哪个用户消耗了多少」 |
| `admin_audit` | `org_id TEXT` | NULL = 平台级操作 |

其余表（assignments / tokens / billing_periods / budget_alerts / service_credentials）经父级继承，不加字段。

### 3.3 org 隔离一致性约束

1. **assignment 写入校验**：`project.org_id == model.provider.org_id` 或 `provider.org_id IS NULL`（平台代付模型可分配给任意 org）。
2. **`projects.org_id` / `providers.org_id` 不可 PATCH 修改**（避免存量数据被搬动）。
3. **读面过滤**：`/pub/v1/models` 按 token 所属 project 过滤——**投影逻辑本身不用改**，org 隔离只需守住 assignment 写入这一道。

### 3.4 迁移

建 `slug = 'default'` 的 org（`kind = enterprise`）；**现有 4 个 provider 全部 `org_id = NULL`（平台代付）**；6 个现有 project 全归 default org。

**实现分两阶段，阶段 1 完成前不开放第二个 org。**

---

## 四、token 契约

沿用 Tier 0 已定的 HS256 + 被调方本地验签（`Tier0-agent凭证统一-规范.md`），不引入第二套体系。

### 4.1 access token

| claim | 类型 | 必填 | 说明 |
|---|---|---|---|
| `iss` | string | 是 | 固定 `model-hub` |
| `sub` | string | 是 | `usr_xxx` |
| `org_id` | string | 是 | `org_xxx` |
| `org_kind` | string | 是 | `personal` \| `enterprise` |
| `aud` | string[] | 是 | 该用户有权访问的 project slug 数组 |
| `scope` | string[] | 是 | 三段式 `服务:域:动作` |
| `iat` | integer | 是 | 签发时间（Unix 秒） |
| `exp` | integer | 是 | `iat + 900`（15 分钟） |
| `jti` | string | 是 | UUIDv4，供撤销列表 |

`alg = HS256`，`additionalProperties: false`。

### 4.2 refresh token

不透明随机串（≥32 bytes base64url），DB 存 SHA-256 hash（`sessions.refresh_hash`）。TTL 30 天。**可撤销**（`sessions.revoked_at`）。

### 4.3 密钥

| 变量 | 用途 |
|---|---|
| `USER_IDENTITY_SIGNING_KEY` | hub 签发（≥32 chars；未设时 auth 端点 503） |
| `USER_IDENTITY_VERIFY_KEY` | 产品侧验签（值同签发密钥） |

**与 service identity 的 `SERVICE_IDENTITY_*` 分开**：人和服务的信任级别不同，密钥泄漏的影响面也不同。

### 4.4 产品侧校验顺序

**验签 → `aud`（自身 slug ∈ aud）→ `exp`（now < exp）→ `scope`（存在一项覆盖端点）**。

参考实现可对齐 `zeus/src/http/service-identity.ts`。

---

## 五、端点契约

### 5.1 公开面（产品侧调用）

| 端点 | 鉴权 | 说明 |
|---|---|---|
| `POST /pub/v1/auth/register` | 无（限流） | body `{ email, password, kind?, display_name?, org_name? }` → 201 `{ access_token, refresh_token, expires_in, user, org }` + 写中心 cookie |
| `POST /pub/v1/auth/login` | 无（限流） | body `{ email, password }` → 200 同上 |
| `GET /auth/authorize` | 中心 cookie | query `client_id`, `redirect_uri`, `state`, `scope?`, `code_challenge?`, `code_challenge_method?` → 302 回 `redirect_uri?code=...&state=...`；无中心 cookie → 302 到错误页或返回 `login_required` |
| `POST /pub/v1/auth/token` | project token | body `{ code, redirect_uri, code_verifier? }` → 200 `{ access_token, refresh_token, expires_in, user, org }` |
| `POST /pub/v1/auth/refresh` | 无（refresh token 即凭证） | body `{ refresh_token }` → 200 `{ access_token, expires_in }`（refresh token 轮换） |
| `POST /pub/v1/auth/logout` | refresh token | body `{ refresh_token }` → 204，撤销 session + 清中心 cookie |
| `GET /pub/v1/whoami` | access token | → `{ user, org, memberships, aud, scope }` |
| `PATCH /pub/v1/auth/password` | access token | body `{ old_password, new_password }` → 204 |

### 5.2 管理面

| 端点 | 权限 | 说明 |
|---|---|---|
| `GET /api/admin/users` | admin | 列表 |
| `POST /api/admin/users` | owner | 开通（用于 owner 手工创建企业账号） |
| `PATCH /api/admin/users/:id` | owner | 改 status / kind |
| `GET /api/admin/orgs` | admin | 列表 |
| `POST /api/admin/orgs` | owner | 建 org |
| `GET/POST/PATCH/DELETE /api/admin/orgs/:id/product-access` | owner | org × project 授权 |
| `GET /api/admin/sessions` | admin | 活跃会话（审计用） |
| `DELETE /api/admin/sessions/:id` | owner | 强制下线 |

### 5.3 OAuth client

**复用 `projects` 作为 OAuth client**，不新造一套：

- `client_id` = project slug
- `client_secret` = 现有 project token（`tokens` 表，SHA-256 hash 存储）
- `redirect_uri` 白名单：新增 `projects.allowed_redirect_uris`（JSON array），`/auth/authorize` 与 `/pub/v1/auth/token` 两侧都要校验
- **loopback 通配**：`http://127.0.0.1:*/callback` 形式仅对 loopback host 生效（CLI 端口动态，见 §7.3）；其他 host 必须精确匹配，不支持任何通配

### 5.4 限流

复用现有 `SlidingWindowRateLimiter` + `login_attempts` 表：

| 端点 | 限额 |
|---|---|
| `/auth/login` | 5 次失败 / 15 分钟 / IP+email |
| `/auth/register` | 10 次 / 小时 / IP |
| `/auth/refresh` | 60 次 / 小时 / session |
| `/auth/authorize` | 120 次 / 小时 / IP |

---

## 六、安全要求

### 6.1 密码哈希

`crypto.scrypt`（Node 内置，零 native 依赖），参数：`N = 2^15`, `r = 8`, `p = 1`, `keylen = 32`，随机 16 bytes salt。

存储格式：`scrypt$N$r$p$<salt_b64>$<hash_b64>`。校验用 `crypto.timingSafeEqual`。

### 6.2 授权码

- 一次性（`used_at` 标记，二次使用即作废整个 session 链）
- TTL 60 秒
- `redirect_uri` 必须与 authorize 时完全一致
- PKCE S256 支持（`code_challenge` / `code_verifier`）；本地自用可选，但**产品侧 SDK 默认开启**

### 6.3 CSRF

- `state` 参数由产品生成并校验（≥16 bytes 随机）
- 中心 cookie `SameSite=Lax`

### 6.4 审计

`admin_audit` 增加 action：`user.register` / `user.login` / `user.logout` / `session.revoke` / `product_access.grant`。`actor` 扩展为 `owner|operator|<usr_id>`。

### 6.5 密码重置

hub 无邮件通道。首版：**owner 用 CLI 脚本重置**（对齐 `agent-world/packages/server/scripts/reset-password.ts` 的做法）。

预留 `MailChannel` 抽象（`sendVerification` / `sendPasswordReset`），首版实现为 `NoopMailChannel`（重置码落日志/文件，仅本地自用）。

---

## 七、产品侧接入

### 7.1 kit 子路径

`@model-hub/model-kit/auth` 导出（已实现，见 `packages/model-kit/src/auth.ts`）：

```ts
// 纯函数验签（本地，不依赖 hub 在线）
export function verifyUserToken(
  secret: string, token: string, now?: number,
): UserTokenClaims | null;

// 框架无关守卫：web-standard Request → 判定
export function createUserAuthMiddleware(opts: {
  verifyKey: string;         // USER_IDENTITY_VERIFY_KEY
  selfSlug: string;          // 本产品 project slug，必须出现在 aud 里
  requiredScope?: string;    // 可选 scope 守卫
  clockSkewSeconds?: number; // 产品时钟比 hub 快时的容差
  extractToken?: (req: Request) => string | null;  // 默认读 Authorization: Bearer
}): (request: Request) => AuthDecision;
// AuthDecision = { ok: true; claims } | { ok: false; status; code; message }

// PKCE S256 对（每次登录生成，不复用）
export function createPkcePair(): { verifier: string; challenge: string };

// 协议封装：服务端 / CLI 侧调用 hub auth 端点
export function createSsoClient(opts: {
  hubUrl: string;
  projectToken: string;      // client_secret
  selfSlug: string;
  redirectUri: string;
  fetch?: typeof fetch;      // 测试注入
}): {
  authorizeUrl(state: string, opts?: {
    scope?: string[]; codeChallenge?: string;
  }): string;
  exchangeCode(code: string, verifier?: string): Promise<TokenSet>;
  refresh(refreshToken: string): Promise<TokenSet>;
  logout(refreshToken: string): Promise<void>;
  whoami(accessToken: string): Promise<Whoami>;
};
```

**为什么中间件不是 `Middleware` 类型**：kit 的依赖只有 `ws`，不绑任何 web 框架。守卫返回判定结果，产品自己接进 Hono / Express / CLI：

```ts
const guard = createUserAuthMiddleware({ verifyKey, selfSlug: 'auriga' });
app.use('*', async (c, next) => {
  const decision = await guard(c.req.raw);
  if (!decision.ok) return c.json({ error: decision.code }, decision.status);
  c.set('user', decision.claims);
  await next();
});
```

**`authorizeUrl` 第二参数是对象而非 `scope[]`**：PKCE 必须能传进去，否则 SDK 无法默认开启 PKCE（§7.3）。

**失败抛 `UserAuthError`**（带 `code` / `status`），hub 返回的错误码原样透出。

### 7.2 接入 checklist（每个产品）

**hub 侧（owner 一次性配好）**

1. project 存在
2. `allowed_redirect_uris` 已注册（web 填精确 URI；CLI / 原生应用填 `http://127.0.0.1:*/callback`）
3. `product_access` 已授权给目标 org

**产品侧**

4. 配 `MODEL_HUB_URL` / `MODEL_HUB_TOKEN`（已有）+ `USER_IDENTITY_VERIFY_KEY`
5. 实现登录交互——**形态由产品自己决定**：web 用 302 到 `authorizeUrl(state)` + `/auth/callback` 路由 `exchangeCode(code)`；CLI / 原生应用用 loopback 或设备码；也可以完全不提供登录（走 §7.4 未登录模式）
6. 存本地 session（web 用 cookie，CLI 用 0600 文件）
7. 受保护入口挂 `createUserAuthMiddleware`（本地验签，不依赖 hub 在线）
8. 登出 → `logout(refreshToken)` + 清本地 session
9. 验证：注册 → 登录 → 刷新 → 登出；已登录时 usage 带 `user_id`

**跨产品免登**（`/auth/authorize` 读中心 cookie 直接换 code）需要至少两个产品都接了登录才能验证；第一个产品接入时只能验证单产品闭环。

### 7.3 hub 侧对各产品形态的支持点

登录 UI 由各产品自己设计（web 登录页、CLI 交互、设备码都是产品侧的事），hub 不规定产品怎么跟用户交互。hub 侧只保证不同形态都能接上，因此需要提供：

| 支持点 | 为什么需要 |
|---|---|
| **`allowed_redirect_uris` 支持 loopback 通配** | CLI / 原生应用的回调端口是动态的（RFC 8252 loopback）。注册 `http://127.0.0.1:*/callback`；**仅 loopback host 允许通配**，其他 host 必须精确匹配 |
| **PKCE（S256）** | 回调落在用户本机时 `client_secret`（project token）无法保密，PKCE 是主要防线。hub 侧实现 `code_challenge` / `code_verifier` 校验；kit SDK 默认开启 |
| **`state` 透传** | 产品侧自行生成与校验，hub 只原样回传 |
| **中心 cookie 只认浏览器** | 免登对 CLI 依然成立：用户在浏览器登录过 hub 之后，产品再发起 authorize 直接免密换 code，不需要产品读中心 cookie |
| **refresh token 可撤销** | 产品侧 token 存本地文件（0600），需要能登出与强制下线 |

**产品侧自己决定**（hub 不管）：登录页长什么样、CLI 用 loopback 还是设备码、token 存哪个路径、是否支持多账号切换。

**备选（hub 侧暂不实现）**：设备码流程（Device Authorization Grant，`/auth/device/code` + `/auth/device/token`）。若某产品需要无浏览器的 SSH 远程登录，届时再加；首版不需要。

### 7.4 未登录必须继续可用

Tier 0 当前口径是本地自用，很多调用背后没有「人」（本地脚本、CI、定时任务）。因此**用户身份是可选维度，不是前置条件**：

| 模式 | 凭证 | usage 归因 |
|---|---|---|
| 未登录 | project token + 0600 缓存的内置 key（现状不变） | project + org，`user_id = NULL` |
| 已登录 | 用户 access token（本地验签） | project + org + `user_id` |

hub 侧的保证：`usage_events.user_id` nullable（见 §3.2）；project token 继续有效，不因引入用户身份而失效；`/pub/v1/models` 与 `/pub/v1/usage` 对未登录调用方行为不变。

---

## 八、默认值（owner 可返工）

| 项 | 默认 |
|---|---|
| 唯一标识 | email（小写归一化），不支持手机号/用户名 |
| 密码哈希 | scrypt（Node 内置） |
| 邮箱验证 | 不做 |
| 密码重置 | owner CLI + `NoopMailChannel` 预留 |
| 个人/企业 | 注册时选 `kind`；个人自动建 personal org |
| token 体系 | 与 service identity 并列，密钥分开 |
| access TTL | 900 秒（与 service identity 一致） |
| refresh TTL | 30 天，DB 存 hash，可撤销 |
| org 阶段 1 | 加字段 + assignment 校验 + 读面过滤；**不开第二个 org** |

---

## 九、实施顺序

| 步 | 内容 | 验收 | 状态 |
|---|---|---|---|
| 1 | migration 019–024：users / organizations / memberships / product_access / sessions / auth_codes + 现有表挂 org_id | migration 在容器内应用成功；现有 6 project 归 default org；4 provider `org_id = NULL` | **已完成 2026-12-06** |
| 2 | hub auth 端点 + 密码哈希 + token 签发 + 中心 cookie | curl 注册/登录/refresh/logout/whoami 全通 | **已完成**（`ceb826d`） |
| 3 | `/auth/authorize` + `/pub/v1/auth/token` + redirect_uri 白名单 + PKCE | 手动跑通授权码流程 | **已完成**（`ceb826d`） |
| 4 | kit `auth` 子路径 + 验签中间件 + SSO client | kit 单测覆盖验签失败/aud 不匹配/exp 过期 | **已完成**（`87c5c76`） |
| 5 | auriga 试点接入（联调产品） | 注册 → 登录 → 刷新 → 登出；`/costs` 可见 auriga usage | **模型侧已完成 2026-12-06；登录未做** |
| 5.5 | hub 身份管理面 `/api/admin/users`、`/api/admin/orgs`、`PUT /api/admin/orgs/:id/product-access` | 注册企业用户默认零授权 → admin 授权 → 该用户重新登录后 `aud` 出现该产品；停用账号后登录 403 且会话清空 | **已完成 2026-12-06** |
| 6 | org 隔离读面过滤 + assignment 跨 org 校验 | 跨 org assignment 被拒；投影不泄漏 | 未开始 |
| 7 | 其余产品迁移（zeus → job-agent → commerce → atlas → loom → agent-world） | 每个产品走 §7.2 checklist | 未开始 |

### 9.1 步骤 1 的实测结果（2026-12-06）

- 镜像重建：`model-hub:latest`（旧镜像留作 `model-hub:pre-identity-20261206` 供回滚）
- 迁移前备份：`model-hub.pre-019-20261206-111952.db`（volume 内）+ `backups/model-hub.pre-019-20261206.db`（host，17 表 / 19 条 ledger / 660 行 usage）
- 应用结果：`019_service_credentials, 020_identity_core, 021_identity_session, 022_org_columns, 023_org_backfill, 024_usage_user_dim` 六条全成功
- 数据核对：ledger 25 条（24 文件，`012` 占两条）；7 张新表齐；1 个 `default` org（enterprise）；6 project 全归它、0 未归；4 provider 全 `org_id = NULL`（平台代付）；usage 660 行全归 org 且 `user_id` 全 NULL；`product_access` 6 条
- 端点实测：注册 201 / 登录 200 / whoami 200（aud 覆盖 6 产品）/ refresh 轮换 / 旧 refresh 重放 400 / logout 204 / logout 后 refresh 400
- SSO 实测（用 auriga 真实 project token）：`/auth/authorize` 302 带 code + state 回传 / token 兑换 200 且 PKCE 校验通过 / code 重放 400 且撤销全部 session / 无 cookie 时回 `login_required`
- 回归：`/pub/v1/models`（auriga 2 model，revision 91）与 `/pub/v1/usage/summary` 行为不变；9 个既有 token 全部有效
- 测试数据已清理：users / memberships / sessions / auth_codes 归零，仅保留 `default` org 与其 6 条 `product_access`
- 环境变量：容器新增 `USER_IDENTITY_SIGNING_KEY`（.env，43 字符），compose 已接引用

**回滚路径**：`docker tag model-hub:pre-identity-20261206 model-hub:latest && docker compose up -d`，再用 host 备份覆盖 volume 内 db。注意 020–024 只加表加列加 trigger，回滚镜像后旧代码不认识这些列，但不会报错。

---

## 十、待拍板

| # | 项 | 建议 |
|---|---|---|
| 1 | email 是否唯一标识（不支持手机号/用户名） | 是 |
| 2 | 邮箱验证 / 自助密码重置首版是否不做 | 不做（hub 无邮件通道） |
| 3 | 用户 token 沿用 HS256（与 service identity 同算法、密钥分开） | 是 |
| 4 | 个人/企业注册时区分还是注册后升级 | 注册时选 |
| 5 | `product_access` 由 owner 手工授权还是注册时自动开通全部产品 | 待定——建议个人用户自动开通全部，企业用户由 owner 授权 |
| 6 | access token TTL 是否与 service identity 统一为 900s | 是 |

---

## 附：与既有体系的关系

| 体系 | 归属 | 关系 |
|---|---|---|
| service identity（服务/agent） | model-hub 签发 | **并列**，不合并。HS256 + 本地验签 + scope 三段式规则共用 |
| 模型凭证投影（project token → assignment） | model-hub | 不动。project token 兼作 OAuth `client_secret` |
| Agent 执行身份（agent-ops Runtime/Role/Profile） | agent-ops | 不动 |
| 外部 BYOK key | 各产品自持 | 不动（owner 已拍板：产品侧全包，hub 只给规范） |
| 产品侧 RBAC | 各产品 | 不动。hub 只回答「你是谁」，不回答「你能做什么」 |

### 9.2 auriga 试点：模型侧已接入（2026-12-06）

auriga 换掉了自研的 `src/model/hub.ts`（131 行），改用 `@model-hub/model-kit` 提供目录、解析、凭证与上报，**但保留了自己的 OpenAI-compatible driver**。

**为什么不直接用 kit 的 `chat`/`stream`**：kit 的 driver 只读 `content` 和 `delta`（源码里 `tool_call` 出现 0 次），而 auriga 是 agent harness，核心就是 tool call loop。kit 拿不出 tool_calls，这条路走不通。所以分层是——kit 给「hub 欠产品的四样东西」，driver 仍归产品。这也是 §7.3「hub 只提供接口和规范」在代码上的落地形态。

**改了什么**：

| 项 | 之前 | 现在 |
|---|---|---|
| 目录 | 每次 `fetchHubCatalog` 现拉 | kit 的 ETag 缓存 + 5 分钟后台刷新，一份 catalog 全进程共享 |
| 解析 | 自己 find by model/alias | `kit.resolve(alias)` / `kit.primary('text')` |
| assignment_id | **丢弃** | 保留并写进 usage |
| pricing | **丢弃** | hub 侧按 assignment 计价（cost_micros） |
| usage 上报 | **完全没有** | 每次调用后 `postUsage`（feature=`chat`，billing=`builtin`） |
| 部署形态 | 直接顶层 import | lazy 动态导入，`--version` 不依赖 hub 包 |

**实测（生产容器，三次真实调用）**：

```
feature=chat  assignment_id=asn_07e815c4b26b5667ba6371b5933a843a
input=6889  output=16  cost_micros=17463
org_id=org_00000000000000000000000000000001  user_id=null
```

`cost_micros` 非零证明 assignment 的 pricing 真正参与了计价；`user_id` 为 null 是因为 auriga 目前只有 project token，没有用户身份（步骤 5 的登录部分）。

**同轮修掉的 hub 缺陷**：`usage_events` 的 `org_id`/`user_id` 列在 023/024 加好并回填了存量 660 行，但**写入路径从没写过这两列**，迁移后每条新上报都是 `org_id = NULL`，会从所有 org 维度汇总里漏掉。已补 `ProjectView.org_id` 暴露 + `POST /pub/v1/usage` 落库（`22a2020`）。

**仍未做**：`auriga auth login`（loopback + PKCE，§7.3）。它不阻塞模型链路——§7.4 要求「未登录必须继续可用」，当前正是这个状态。

### 9.3 步骤 5.5：身份管理面（2026-12-06）

`apps/hub/src/routes/admin/identity.ts`，挂在 `/api/admin` 下，全部走 `requireAdmin` + `writeAudit`：

| 端点 | 作用 | 权限 |
|---|---|---|
| `GET /users` | 用户列表，内联其所属 org（slug/role） | admin |
| `GET /users/:id` | 单用户 + orgs + 活跃 session 列表 | admin |
| `PATCH /users/:id` | 只允许改 `status`（`active\|disabled`）；停用时同时撤销该用户全部 session | owner |
| `DELETE /users/:id/sessions` | 强制下线（不动密码、不禁用账号） | owner |
| `GET /orgs` | org 列表，带成员数与已授权产品数 | admin |
| `GET /orgs/:id` | 全部产品 × enabled 矩阵 + 成员列表（不只列已授权项） | admin |
| `PUT /orgs/:id/product-access` | body `{project_ids: [...]}`，**replace 语义**；有未知 project id 则整体 400 且不写入 | admin |

**为什么 `PUT` 是 replace 而不是 append**：授权的真相是「这个 org 现在能用哪几个产品」，如果做成增量，撤回就必须再加一个 DELETE，而「撤回」正是最容易被漏掉的那个操作。

**闭环实测**（容器内，2026-12-06）：

1. 企业注册 `201`，`org=e2e-demo-co`，`aud=[]`——企业组织**默认零产品授权**
2. `GET /api/admin/orgs/:id` → 成员 1、产品 6、已授权 0
3. `PUT product-access {[auriga]}` → `200`，`allowed_products=["auriga"]`
4. 该用户重新登录 → `aud=["auriga"]`（授权在签发时进入 token，不需要改中间件）
5. `PUT product-access {[]}` → 重新登录 `aud=[]`（撤销即时生效）
6. `PATCH user {disabled}` → `200`，之后登录 `403`，旧 refresh token `400`（session 已随停用清空）

测试 `apps/hub/test/identity-admin.test.ts` 10 例；`npm test` 全量 509 通过。

**已知边界**：撤销授权不影响已签发的 access token，它最长还能活 900 秒（TTL 上限即暴露窗口）。要立即失效只能靠停用账号，或等后续加 token 黑名单——当前按「900 秒可接受」处理。

**尚未做**：`apps/hub/web` 下没有 users/orgs 页面，管理面目前只有 API。
