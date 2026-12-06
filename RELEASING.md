# Releasing model-kit

**2026-12-06 起口径变更**：TypeScript 客户端 `packages/model-kit` 改为发
**npm 公开包** `@model-hub/model-kit`（决策见 bayjf
`docs/tier0/Tier0-model-hub接入策略与统一身份决策-2026-12-06.md` §2.7）。
原来的 git-tag 依赖不再作为新接入的推荐方式——它要求消费方并排 clone 本仓，
CI 里也得两仓并列。Python 客户端 `clients/python` 仍走 git tag（是否发
PyPI 未决）。

## Publishing `@model-hub/model-kit`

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

**当前阻塞（2026-12-07）**：`~/.npmrc` 里的 `//registry.npmjs.org/:_authToken`
已失效——`npm whoami` 返回 401，`npm publish` 返回 404。需要 owner 重新
`npm login --registry=https://registry.npmjs.org/`。包已就绪为 `0.5.0`
（去 private、public、65 文件 / 49.1 kB，构建通过），登录后一条命令即可发。

## Versioning

- Tags are annotated semver: `vMAJOR.MINOR.PATCH`.
- Keep `version` in `packages/model-kit/package.json` and
  `clients/python/pyproject.toml` in lockstep, then tag the release commit.
- Current release: `v0.1.0`.

## Consumption coordinates (verified 2026-10-28)

### pnpm projects (agent-world, job-agent, future pnpm apps)

```jsonc
"@model-hub/model-kit": "git+ssh://git@github.com:bayernjf/model-hub.git#vX.Y.Z&path:/packages/model-kit"
```

- The `&path:/packages/model-kit` fragment is **pnpm-only**. Without it, pnpm
  (and npm) unpack the repo root, which is the private workspace root package,
  and `@model-hub/model-kit` cannot be resolved.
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

### npm projects (zeus)

npm does **not** support a subdirectory in git URLs (the whole fragment is
treated as the git ref), so npm projects cannot consume the workspace subpackage
this way today. zeus keeps the sibling `file:` dependency
(`file:../model-hub/packages/model-kit`) for development and same-host Docker
builds; if zeus ever needs a detached (non-sibling) deployment, revisit this
(standalone publishable layout or npm→pnpm migration) rather than inventing an
unsupported syntax.

## Release checklist

1. Land the changes on `main` (normal feature → dev → main PR flow).
2. `npm run check:all` green at the release commit.
3. Annotated tag + push:
   ```bash
   git tag -a vX.Y.Z -m "Release vX.Y.Z"
   git push origin vX.Y.Z
   ```
4. Smoke-test the coordinates above in a throwaway project: install from the
   tag, then `import { initModelKit } from '@model-hub/model-kit'` and
   `import model_hub_client` must resolve.
