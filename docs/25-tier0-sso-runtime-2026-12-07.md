# Tier 0 SSO 运行时验收（2026-12-07）

代码写对不等于跑得通。这份文档记的是**容器重建之后、用真实 HTTP 走完三段跳转**的结果：
三个产品（atlas / loom / commerce）各自从自己的登录入口出发，经hub 授权，回到自己的回调，
最后拿到本地会话。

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

三家全部通过：authorize 跳到了宿主可达的 hub，回调落在自己的入口端口，会话 cookie 正常种下。

## 五、改动与提交

| 仓 | 提交 | 内容 |
|---|---|---|
| atlas | `17f9111` | `docker-compose.local.yml` 同时钉住内部服务名与宿主回环两个地址 |
| loom | `2a252dc` | backend 映射 `127.0.0.1:3032:8000`；`model_hub_sso/router.py` 补 `import base64` |

commerce 没有代码改动：`MODEL_HUB_BASE_URL=http://model-hub:8791` 落在 `ops-console/.env`（gitignored），
容器经 `env_file` 读取。这一项若是团队共用，应移到 compose 的 `environment`，但那份文件当前有其他在途改动，未动。

## 六、复现

```bash
# 1. 重建
cd atlas      && docker compose -f docker-compose.yml -f docker-compose.local.yml up -d --build atlas
cd loom/infra && docker compose up -d --build backend     # 首次构建要 git-clone 客户端，见第七节
cd commerce/ops-console && docker compose up -d --build ops-console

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

## 八、仍未做的

- **各产品自己的 UI 登录页**：三家现在只有后端路由，页面上还没有"用 model-hub 登录"的按钮。
  访问 `/…/login` 能跑通，但用户不会手敲这个 URL。
- **loom 前端**：`infra-frontend-1` 仍是旧镜像，本次只重建了 backend。前端要展示身份信息才需要重建。
- **job-agent（Tier 1）**：白名单已登记，未接。
