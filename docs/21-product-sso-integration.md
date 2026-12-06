# 产品侧接入统一身份（SSO）

> 面向要接 model-hub 身份的产品：照这份做完，产品的用户体系就归 hub，产品只留 UI 和授权。
> 设计背景与数据模型见 [`20-unified-identity.md`](20-unified-identity.md)。

## 1. 分工：谁负责什么

| 归 hub（IdP） | 归产品 |
|---|---|
| 注册、登录、密码哈希、会话签发 | 登录按钮、表单、品牌样式 |
| 用户 / 组织 / 成员关系 | 本产品内的角色与权限（RBAC） |
| 哪些组织能用哪些产品 | 登录后的业务数据 |
| 授权码、token 签发与刷新 | token 的本地存储与刷新时机 |
| 端点 `/signin`（浏览器无会话时的兜底登录页） | 自己的登录页（可选，见 §4） |

一句话：**hub 回答「你是谁」，产品回答「你能干什么」**。

## 2. 接入前准备

1. 在 hub 管理台建项目，slug 就是 OAuth 的 `client_id`（如 `auriga`）。
2. 给项目配 `allowed_redirect_uris`（支持 `http://127.0.0.1:*/callback` 这类通配）。
   管理台之外用 admin API 一步到位：

   ```bash
   PATCH /api/admin/projects/{id}
   { "allowed_redirect_uris": ["http://127.0.0.1:*/auth/model-hub/callback"] }
   ```

   校验规则（乱配会在写入时就被拒，而不是等到登录才发现不匹配）：非回环地址必须
   `https`；通配端口只对回环主机有效；不能带 `#fragment`；最多 20 条、自动去重。
   传 `[]` 表示撤销该产品全部回调，SSO 随之停用。
3. 拿项目的 project token（`mh_…`），它同时是 OAuth client secret，只放产品服务端，不进浏览器。
4. 让组织对该产品有权限：个人组织注册即全开；企业组织由 owner 在 `/orgs` 勾选。

## 3. token 长什么样

`aud` 决定这个 token 能用在哪：产品侧的守卫必须校验 `aud` 含自己的 slug，否则拿 A 产品的 token 就能登 B 产品。

```json
{
  "iss": "model-hub", "sub": "usr_…", "org_id": "org_…", "org_kind": "personal",
  "aud": ["auriga", "zeus", "…"],
  "scope": ["auriga:identity:use", "…"],
  "iat": 1796572829, "exp": 1796573729, "jti": "…"
}
```

access token 900 秒，refresh 30 天。签名 HS256，验签密钥与 hub 的 `USER_IDENTITY_SIGNING_KEY` 相同。

## 4. 三种接入形态

### 4.1 产品有 web 端，且愿意自己做登录表单

浏览器里调 hub 的登录端点，cookie 落在 hub 域，然后跳 authorize：

```
1. POST /pub/v1/auth/login  {email, password}      → 200 + 中央会话 cookie
2. 浏览器导航 GET /auth/authorize?client_id=<slug>&redirect_uri=…&state=…&code_challenge=…
                                                   → 302 回 redirect_uri 带 code
3. 服务端 POST /pub/v1/auth/token  {code, redirect_uri, code_verifier}（Bearer project token）
                                                   → 200 {access_token, refresh_token, user, org}
```

注意：产品**读不到**中央会话 cookie（那是 hub 域的），产品只拿 code 换来的 token。

### 4.2 CLI / 没有登录页的产品

CLI 起一个 loopback 监听，打开浏览器到 authorize。hub 发现没有会话且请求是浏览器，会 302 到 `/signin?return_to=…`；用户在那里登录后自动回到 authorize，拿到 code 回调 CLI。

这条路径是 CLI 能做 SSO 的前提 —— 没有它，CLI 无处登录。参考实现：`auriga/src/cli/auth.ts`。

### 4.3 纯服务端 / 无浏览器

`/auth/authorize` 对非浏览器请求（`Accept` 不含 `text/html`）不做页面跳转，直接回 `error=login_required`。这类调用方应当用已登录用户已有的 token，或走 §4.1 在浏览器里换一次。

## 5. 用 kit 接线（推荐）

`@model-hub/model-kit/auth` 已经把协议包完，产品只需要决定「怎么触发登录」和「token 存哪」。

```ts
import { createSsoClient, createPkcePair } from '@model-hub/model-kit/auth';

const sso = createSsoClient({
  hubUrl: 'http://127.0.0.1:8791',
  projectToken: process.env.MODEL_HUB_TOKEN!,
  selfSlug: 'auriga',
  redirectUri: 'http://127.0.0.1:3000/auth/callback',
});

const pkce = createPkcePair();
const url = sso.authorizeUrl(state, { codeChallenge: pkce.challenge });
// 把浏览器送到 url；回调里拿 code：
const tokens = await sso.exchangeCode(code, pkce.verifier);
```

守路由：

```ts
import { createUserAuthMiddleware } from '@model-hub/model-kit/auth';

const guard = createUserAuthMiddleware({
  verifyKey: process.env.USER_IDENTITY_VERIFY_KEY!,
  selfSlug: 'auriga',
  requiredScope: 'auriga:identity:use',
});

// Hono 三行包装
app.use('/api/*', async (c, next) => {
  const decision = await guard(c.req.raw);
  if (!decision.ok) return c.json({ error: decision.code }, decision.status);
  c.set('user', decision.claims);
  await next();
});
```

验签在本地做，hub 挂了不影响已登录用户。

## 6. 产品侧要自己实现的清单

- [ ] 登录入口（按钮 / CLI 命令），触发 authorize 跳转
- [ ] `state` 与 PKCE verifier 的暂存（一次性，用完即弃）
- [ ] token 的本地存储（0600 文件 / httpOnly cookie / keychain）
- [ ] 过期前用 refresh token 续期
- [ ] 退出：调 `POST /pub/v1/auth/logout` 撤 refresh token，清本地
- [ ] `aud` 校验（用 kit 的 middleware 就自动做了）
- [ ] 本产品的 RBAC（hub 不管这个）

## 7. 常见错误码

| 码 | 含义 | 处理 |
|---|---|---|
| `login_required` | authorize 时无中央会话 | 跳 `/signin`，或先让用户登录 |
| `access_denied` | 该组织没有此产品的授权 | 提示找 owner 开通 |
| `invalid_redirect_uri` | 回调地址不在白名单 | 检查项目配置 |
| `invalid_credentials` | 邮箱密码错 | 提示重试 |
| `wrong_audience` | token 不是发给本产品的 | 检查 `selfSlug` |
| `rate_limited` | 登录/授权频率超限 | 退避重试 |

## 8. 已验证与未验证（2026-12-07）

**已实测**（真实请求打本地 hub）：注册 → 登录 → 带会话 authorize 拿到 code → 用 project token 换 token → whoami 返回 user/org/membership/aud，`aud` 含全部 7 个产品。

**未验证**：真实浏览器点击 `/signin` 表单的那一跳（协议层一致，但页面交互没有人工走过）；企业组织 `aud=[]` → 授权 → 重新登录的完整复跑；refresh token 续期与 logout 的端到端。
