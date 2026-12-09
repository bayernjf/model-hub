# Tier 0 SSO 运行时验收（2026-12-07）

代码写对不等于跑得通。这份文档记的是**容器重建之后、用真实 HTTP 走完三段跳转**的结果：
五个产品（atlas / loom / commerce / job-agent / zeus）各自从自己的登录入口出发，经 hub 授权，
回到自己的回调，最后拿到本地会话。

前四家是容器里的服务，zeus 是宿主上直接起的 Node 进程，形态差异和它踩的坑单列在第十二节。

## 一、为什么要单独验一次

前一阶段各产品的改动都是"authorize 用浏览器可达的地址、token 兑换用内部地址"这一条，
但 compose 层没有把新变量接进容器，也没人把容器重建过。所以审查看起来都对，
运行时全是死的：

| 产品 | 发现的问题 | 性质 |
|---|---|---|
| atlas | `.env` 里有 `ATLAS_MODEL_HUB_PUBLIC_URL`，但 `docker-compose.yml` 从不转发；且 SSO 读 `ATLAS_MODEL_HUB_URL`，local 覆盖只设了 `MODEL_HUB_URL`，于是 token 兑换打到容器自己的 `127.0.0.1:8791` | 旋钮没接到制品 |
| loom | backend 只 `expose: 8000`，没映射宿主端口，而 `LOOM_MODEL_HUB_PUBLIC_URL` 默认就是 `127.0.0.1:3032` — 回调地址浏览器打不开；另外 `router.py` 用 `base64` 却没 import，SSO 一开就 500 | 端口缺口 + 代码 bug |
| commerce | `MODEL_HUB_BASE_URL` 未配置，`issuer` 回退到 `127.0.0.1:8791`，容器内指向自己 | 同型 |

三条都属于"配置在文档里存在、在运行时不生效"。

## 二、端口与地址矩阵

| 产品 | 宿主入口 | 回调地址 | hub 内部地址 | hub 公开地址 |
|---|---|---|---|---|
| atlas | `http://127.0.0.1:3022` | `/api/auth/model-hub/callback` | `http://model-hub:8791` | `http://127.0.0.1:8791` |
| loom | `http://127.0.0.1:3032` | `/api/auth/model-hub/callback` | `http://model-hub:8791` | `http://127.0.0.1:8791` |
| commerce ops-console | `http://127.0.0.1:3043` | `/auth/model-hub/callback` | `http://model-hub:8791` | `http://127.0.0.1:8791` |
| job-agent（Tier 1） | `http://127.0.0.1:3000` | `/auth/model-hub/callback` | `http://model-hub:8791` | `http://127.0.0.1:8791` |
| zeus | `http://127.0.0.1:8787` | `/auth/model-hub/callback` | `http://127.0.0.1:8791` | `http://127.0.0.1:8791` |

zeus 跑在宿主上，内部地址与公开地址是同一个；其余四家在容器里，内部走 `tier0-net` 的服务名。

hub 侧 `projects.allowed_redirect_uris` 三项均已按 `http://127.0.0.1:*/...` 通配放行，端口变化不需要改库。

## 三、验收方法

不用浏览器也能验，因为三段跳转全是 302：

```
1) GET  <产品>/…/login            → 302 到 http://127.0.0.1:8791/auth/authorize?client_id=…&state=…&code_challenge=…
2) GET  <第 1 步的 Location>       → 带 hub 的 mh_session cookie，302 回 <产品>/…/callback?code=…&state=…
3) GET  <第 2 步的 Location>       → 带第 1 步种下的 state cookie，302 到产品首页并 Set-Cookie 会话
```

三个产品都必须带自己的 state cookie 走第 3 步，否则返回 `invalid SSO state`——这不是 bug，是 CSRF 防护。

## 四、结果

| 产品 | 第 1 步 | 第 2 步 | 第 3 步 | 落地 cookie |
|---|---|---|---|---|
| atlas | 302 → `127.0.0.1:8791/auth/authorize?client_id=atlas` | 302 → `127.0.0.1:3022/api/auth/model-hub/callback?code=…` | 302 → `/` | `atlas_session` |
| loom | 302 → `127.0.0.1:8791/auth/authorize?client_id=loom` | 302 → `127.0.0.1:3032/api/auth/model-hub/callback?code=…` | 302 → `/` | `loom_hub_session` |
| commerce | 302 → `127.0.0.1:8791/auth/authorize?client_id=commerce` | 302 → `127.0.0.1:3043/auth/model-hub/callback?code=…` | 302 → `/app` | `ops_session` |
| job-agent | 302 → `127.0.0.1:8791/auth/authorize?client_id=job-agent` | 302 → `127.0.0.1:3000/auth/model-hub/callback?code=…` | 302 → `/` | `jobagent_session` |
| zeus | 302 → `127.0.0.1:8791/auth/authorize?client_id=zeus` | 302 → `127.0.0.1:8787/auth/model-hub/callback?code=…` | 302 → `/board` | `zeus_hub_session` |

四家全部通过：authorize 跳到了宿主可达的 hub，回调落在自己的入口端口，会话 cookie 正常种下。
job-agent 落地后 `GET /auth/me` 返回 `kind=user`、`platform=model-hub`、`login=michael@local.test`，
会话 30 天有效。

## 五、改动与提交

| 仓 | 提交 | 内容 |
|---|---|---|
| atlas | `17f9111` | `docker-compose.local.yml` 同时钉住内部服务名与宿主回环两个地址 |
| loom | `2a252dc` | backend 映射 `127.0.0.1:3032:8000`；`model_hub_sso/router.py` 补 `import base64` |
| job-agent | `c7443b8` | `HubAuthProvider` 拆公开/内部两个 hub 地址；新增 `AUTH_COOKIE_SECURE` 让 http 下不发 `Secure`；compose 转 `MODEL_HUB_*`、`CRON_SECRET`、`TRUST_PROXY` |
| zeus | `9ddc918` | 新增 `HubAuth`（签封会话 + state）；登录/回调/登出/`me` 四个端点；`/board` 支持会话模式；文档路由普查 213/6/207 |

commerce 没有代码改动：`MODEL_HUB_BASE_URL=http://model-hub:8791` 落在 `ops-console/.env`（gitignored），
容器经 `env_file` 读取。这一项若是团队共用，应移到 compose 的 `environment`，但那份文件当前有其他在途改动，未动。

## 六、复现

```bash
# 1. 重建
cd atlas      && docker compose -f docker-compose.yml -f docker-compose.local.yml up -d --build atlas
cd loom/infra && docker compose up -d --build backend     # 首次构建要 git-clone 客户端，见第七节
cd commerce/ops-console && docker compose up -d --build ops-console
cd job-agent   && docker compose up -d --build api        # 需要 CRON_SECRET / TRUST_PROXY，见第十节

# 2. 走三段跳转（脚本见验收时使用的临时命令；关键是第 1 步要存 cookie、第 3 步要带上）
```

## 七、loom 构建的坑

`backend/Dockerfile` 从 GitHub 拉 `model-hub-client@python-client-v0.3.0`。本机容器网络到
github.com 不通（`GnuTLS recv error` / `Could not connect`），构建必失败，且 pip 的重试会把
一次构建拖到十几分钟。

绕过办法：用 `model-hub/clients/python/dist/model_hub_client-0.3.0-py3-none-any.whl` 本地安装。
临时把 `pip install … git+https://…` 换成 `pip install --no-index --find-links=/wheels model-hub-client==0.3.0`，
wheel 通过 `COPY .build-tmp/ /wheels/` 进镜像，构建完删掉 `.build-tmp`。

**根治**：把客户端发到 PyPI（`model-hub-client@0.3.0` 已构建好，缺发布凭证），Dockerfile 改成
普通版本号依赖，容器网络就不再需要访问 GitHub。

## 八、UI 登录入口

首次记录时写成"三家都没有 UI 入口"是错的，实测只有 loom 缺：

| 产品 | 入口 | 状态 |
|---|---|---|
| atlas | 根路径未登录时渲染 `Login.tsx`，探测 `/api/auth/model-hub/status` 后显示模型中枢登录按钮（SPA 内部状态切页，没有 `/login` 路径） | 已有 |
| commerce | `/login`（`login.astro`）直接给 `/auth/model-hub/login?returnTo=…` | 已有 |
| loom | 本次新增 `/[locale]/login` | 已补 |

loom 的做法是让前端成为唯一入口：`next.config.mjs` 把 `/api/*` rewrite 给 backend，
`LOOM_MODEL_HUB_PUBLIC_URL` 随之改成 `http://127.0.0.1:3031`，回调落在浏览器已经在的端口上。

两个坑值得记：

- rewrite 的目标地址在 `next build` 时就被序列化进 `routes-manifest`，运行时改环境变量不生效。
  回退值必须写成容器内可达的 `http://backend:8000`，否则会退回 `localhost:3032` 并 `ECONNREFUSED`。
- `<a href="/api/...">` 会被 ESLint 的 `no-html-link-for-pages` 拦下（它把 API 路由当成了页面）。
  这一段必须是整页跳转，按行禁用该规则，不能换成 `Link`。

验证：`/zh-CN/login` 渲染出按钮 → 302 到 hub → 回调种下 `loom_hub_session` → `/api/auth/model-hub/me`
返回 `michael@local.test`；`/api/health` 仍走 Next 自己的 route handler，未被 rewrite 干扰。

注意 loom 后端没有 `/status` 路由（只有 login/callback/me/logout），所以页面无法预先探测开关状态，
SSO 关着时点击按钮会得到 404——这已在页面文案里提示。

## 九、登录态展示

| 产品 | 做法 | 状态 |
|---|---|---|
| atlas | 前端一直有 `/api/auth/me` + `getStoredPrincipal`，登录后即持有身份 | 已有 |
| commerce | `ops_session` 里带 `username` / `role`，页面按 session 渲染 | 已有 |
| loom | 本次在 `ShellLayout` 里服务端请求 `/api/auth/model-hub/me`，顶栏右侧显示邮箱 | 已补 |

loom 的实现刻意做成"装饰性"：后端返回非 200、网络不可达或没有 cookie 时统一得到 `null`，
页面照常渲染，只是不显示邮箱。身份查询不该把一个能用的后台变成 500。

验证：`/zh-CN/workbench` 带会话渲染出 `michael@local.test`，不带会话为 0 处，两者都 200。

## 十、job-agent 的两个容器特有坑

job-agent 是同一份代码在容器里跑才暴露的，值得单独记：

- **authorize 地址不能用服务名**。`MODEL_HUB_URL=http://model-hub:8791` 是给服务端换码用的，
  浏览器解析不了 `model-hub`。首次跳转的 `Location` 指向它，点登录会直接打不开。
  修法是给 provider 加一个只用于 authorize 的公开地址（`MODEL_HUB_PUBLIC_URL`），换码仍走内部名。
- **镜像里 `NODE_ENV=production`，但本地走 http**。会话与临时 Cookie 的 `Secure` 原来是
  `secure: cfg.isProduction`，浏览器收到 `Secure` 的 http cookie 会直接丢弃 —— 现象是登录
  "跳一圈回来还是未登录"，state 校验报 `invalid SSO state`。新增 `AUTH_COOKIE_SECURE`
  显式覆盖，默认仍跟随 `NODE_ENV`，不影响生产 HTTPS。

另外两处是启动闸：镜像里 `NODE_ENV=production` 时，缺 `CRON_SECRET` 或没显式声明
`TRUST_PROXY` 会直接拒绝启动（容器 `Exited (1)`）。compose 现在把两个都转发出来。

## 十一、仍未做的

- **job-agent 的 report 前端（Astro，4321）**：已完成。三个登录墙（`/my`、`/admin`、`/recruit`）
  原来写死 `/auth/github/login`，而 GitHub 未配置、点了等于 501。现在按 `LOGIN_PROVIDER`
  选路，默认 `model-hub`；实测 `/zh-CN/my` 带会话渲染正文、不带会话渲染登录墙。
  同批还修了 `REPORT_PORT`：`astro.config.mjs` 在构建期读它，compose 只给了运行时环境变量，
  于是容器监听 3072 而映射发布 4321，请求一律被 reset。
- **`model-hub-client@0.3.0` 的 PyPI 发布**：wheel 已在 `clients/python/dist/` 构建好，本机无凭证。
  loom 的 Dockerfile 目前靠本地 wheel 绕过 git 依赖。
- **`job-agent/model-hub` 不是副本**：它是软链（`job-agent/model-hub -> ../model-hub`，2026-11-03 建立），
  指回同一份主仓，`.git` 和主仓是同一个。不存在"两份要同步"的问题，也不需要清理。
  job-agent 的 Dockerfile 目前也不需要它（依赖走 `vendor/` 里的 tarball）。

## 十二、zeus：bearer 与浏览器会话并存

zeus 是唯一一个**既有机器调用面、又有人的操作面**的产品，所以它没有把 bearer 换成 SSO，而是让两条并存：

| 调用方 | 凭据 | 说明 |
|---|---|---|
| CLI / CI / 脚本 | `Authorization: Bearer <ZEUS_INTERNAL_TOKEN>` | 原样保留，不动 |
| 浏览器（`/board`） | `zeus_hub_session` cookie | 新增 |

会话是**无状态签封**的（`payload.signature`，HMAC-SHA256），没有会话表，也就不存在"会话清理"问题。
密钥优先取 `ZEUS_HUB_SESSION_SECRET`，未设置时从 `ZEUS_INTERNAL_TOKEN` 派生——这样轮换 operator token
会顺带签出所有浏览器会话，与轮换意图一致。

两个鉴权门（`requireBearer` 只认 operator、`requireServiceScope` 认 operator 或 service identity）都先过
会话门，所以持会话等价于 operator 本人，不绑定单个 scope。

**写请求必须带 CSRF**。cookie 会被跨站表单自动携带，bearer 头不会，因此不安全的动词（非 GET/HEAD/OPTIONS）
要求额外的 `x-zeus-csrf`，并与会话里封存的 `csrf` 常时相等。实测：

```
POST /api/executors  无 csrf          → 403
POST /api/executors  x-zeus-csrf 错值 → 403
POST /api/executors  x-zeus-csrf 正确 → 400（进入业务校验）
```

`return_to` 封在 state cookie 里而不是 query 里，避免开放重定向；只接受同源绝对路径。

### 踩的坑：`localhost` 不等于 `127.0.0.1`

首次联调回调报 `502 hub_exchange_failed: hub token endpoint returned 404`。排查过程：

```bash
curl -X POST http://127.0.0.1:8791/pub/v1/auth/token   # 400 invalid_grant  ← 端点存在
curl -X POST http://localhost:8791/pub/v1/auth/token   # 404 Not Found      ← 换码就是打到这
```

hub 只绑 `127.0.0.1`，`localhost` 在本机先解析到 `::1`，落到别的东西上。zeus 的 `.env` 里
`MODEL_HUB_URL` 原本写的是 `http://localhost:8791`，改成 `127.0.0.1` 后三段立即走通。
**结论：Tier 0 的 hub 地址一律写 `127.0.0.1`，不要写 `localhost`。**

### 运行时实测

```
GET  /auth/model-hub/login?return_to=/board  → 302 hub authorize（client_id=zeus）
GET  hub authorize（带 mh_session）           → 302 /auth/model-hub/callback?code=…&state=…
GET  callback（带 state cookie）              → 302 /board，Set-Cookie zeus_hub_session
GET  /api/auth/me                             → {"user":{…michael@local.test},"csrf":"…","kind":"session"}
GET  /api/state（仅 cookie）                   → 200，返回运行时状态
```

`/board` 在配了 hub auth 时注入 `window.__ZEUS_HUB_AUTH__=true`，页面隐藏"设置令牌"输入框，
401 时直接跳登录。
