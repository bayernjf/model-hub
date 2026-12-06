# Releasing model-kit

**2026-12-06 起口径变更**：TypeScript 客户端 `packages/model-kit` 改为发
**npm 公开包** `@bayjf/model-kit`（决策见 bayjf
`docs/tier0/Tier0-model-hub接入策略与统一身份决策-2026-12-06.md` §2.7）。
原来的 git-tag 依赖不再作为新接入的推荐方式——它要求消费方并排 clone 本仓，
CI 里也得两仓并列。Python 客户端 `clients/python` 仍走 git tag（是否发
PyPI 未决）。

## Publishing `@bayjf/model-kit`

```bash
cd packages/model-kit
npm run build
npm publish --access public --registry=https://registry.npmjs.org/
```

- **必须显式带 `--registry`**：本机默认 registry 是 `registry.npmmirror.com`，
  那是只读镜像，发布会被拒。
- 账号用 `bayjf`（`npm whoami --registry=https://registry.npmjs.org/` 先核对，
  `bayernjf` 只保留 work-learn 历史 maintainer 身份）。
- `private` 必须为 `false`/缺省，否则 npm 直接拒绝发布；`publishConfig.access`
  固定 `public`，scoped 包默认是 restricted。
- 版本按 semver 手动改：新增导出/子路径 = minor，修 bug = patch。

**发布记录**：`@bayjf/model-kit@0.5.0` 已于 2026-12-07 发布到 npm。

- scope 从 `@model-hub` 改成 `@bayjf`：npm 上 `model-hub` 这个名字属于别的
  账号（`/org/create` 提示 name unavailable），`@model-hub/model-kit` 发不上去。
- 认证坑：本机 shell 里 `NPM_CONFIG_USERCONFIG` 指向 Doubao 沙箱的 npmrc，
  直接 `npm whoami` 会读那里并报 E401，而同一个 token 用 curl 打
  `https://registry.npmjs.org/-/whoami` 是 200。发布时显式传 token 才稳：
  ```bash
  TK=$(awk -F= '/_authToken/{print $2}' "$NPM_CONFIG_USERCONFIG")
  npm publish --access public --registry=https://registry.npmjs.org/ \
    --//registry.npmjs.org/:_authToken="$TK"
  ```
- 当前 token 是带 `Bypass 2FA` 的 granular token（`model-hub-publish-local`，
  90 天）。npm 会在 2027-01 撤销一切可直接发布的 bypass token，之后要么带
  `--otp=<6位>`，要么迁到 Trusted Publishing（GitHub Actions OIDC）。
- 发布后 registry 读接口有几分钟 CDN 延迟，`npm view` 短暂 404 属正常；
  用重复 publish 是否报 `403 cannot publish over the previously published versions`
  来判断是否真的成功。

## Versioning

- Tags are annotated semver: `vMAJOR.MINOR.PATCH`.
- Keep `version` in `packages/model-kit/package.json` and
  `clients/python/pyproject.toml` in lockstep, then tag the release commit.
- Current release: `v0.5.0` (npm: `@bayjf/model-kit@0.5.0`).

## Consumption coordinates

**首选（2026-12-07 起）：直接装 npm 包。** git / tarball / `file:` 坐标只在
没网或临时调试时用。

```bash
npm i @bayjf/model-kit@^0.5.0      # pnpm add / bun add 同理
```

包是 **ESM-only**（`"type": "module"`，`exports` 只声明 `import`）。CJS 侧
`require('@bayjf/model-kit')` 会报 `ERR_PACKAGE_PATH_NOT_EXPORTED`，要用
`await import()`；真要给 CJS 消费者用，得加 dual build，不是改一行 exports。

0.5.0 已验证：`import` 主入口 35 个导出、`./auth` 子路径 5 个导出
（`createSsoClient` / `createUserAuthMiddleware` / `createPkcePair` /
`verifyUserToken` / `UserAuthError`），tarball 65 文件。

### pnpm projects (agent-world, job-agent) — 兜底

```jsonc
"@bayjf/model-kit": "git+ssh://git@github.com:bayernjf/model-hub.git#vX.Y.Z&path:/packages/model-kit"
```

- The `&path:/packages/model-kit` fragment is **pnpm-only**. Without it, pnpm
  (and npm) unpack the repo root, which is the private workspace root package,
  and `@bayjf/model-kit` cannot be resolved.
- pnpm runs the package's `prepare` script after the clone; `prepare` builds
  `dist/` on the fly (typescript and @types/node are declared as the package's
  own devDependencies, so the fetch builds standalone).

### Python (atlas, loom, future Python apps)

```text
model-hub-client @ git+ssh://git@github.com:bayernjf/model-hub.git@vX.Y.Z#subdirectory=clients/python
```

uv/pyproject:

```toml
[tool.uv.sources]
model-hub-client = { git = "git+ssh://git@github.com:bayernjf/model-hub.git", tag = "vX.Y.Z", subdirectory = "clients/python" }
```

### npm projects (zeus, commerce)

直接用 npm 包，不再需要 `file:` 兄弟目录坐标：

```jsonc
"@bayjf/model-kit": "^0.5.0"
```

旧写法 `file:../model-hub/packages/model-kit` 仍可用（同机开发/Docker 构建），
但它要求仓库并排 clone，CI 里不成立，迁到 npm 坐标是统一依赖形态的目标状态。

## Release checklist

1. Land the changes on `main` (normal feature → dev → main PR flow).
2. `npm run check:all` green at the release commit.
3. `npm publish`（见文件头的认证命令），确认 registry 上出现新版本。
4. Annotated tag + push:
   ```bash
   git tag -a vX.Y.Z -m "Release vX.Y.Z"
   git push origin vX.Y.Z
   ```
4. Smoke-test the coordinates above in a throwaway project: install from the
   tag, then `import { initModelKit } from '@bayjf/model-kit'` and
   `import model_hub_client` must resolve.
