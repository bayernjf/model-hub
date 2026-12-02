# model-hub UI/UX 评审（2026-12-01）

> 范围：`apps/hub/web/src` 的 Astro + React islands 管理台，重点为 `styles/tokens.css`、`layouts/ConsoleLayout.astro`、`pages/login.astro`、`islands/Models.tsx`、`islands/AsyncState.tsx`。
> 方法：`ui-ux-pro-max`（响应式/模态/触控/可访问性）、`redesign-existing-projects`（视觉与状态审计）、`design-system`（令牌与组件状态）。
> 边界：静态源码审计；未登录/未连接真实 hub 做浏览器走查。

## 结论

model-hub 的视觉令牌与异步状态质量高于 commerce-os：`tokens.css` 有 steel 色阶、power/data/ok/warn/alert、ink 三级、mono/sans、bevel/hair；`AsyncState.tsx` 提供 loading/empty/error 三态，`role="status"`/`role="alert"` + 重试按钮。主要问题是**没有响应式断点**、**导入抽屉不是真正的 dialog**、**触控目标与焦点环缺失**、**关键表格在窄屏不可用**。

## 发现

| 编号 | 优先级 | 问题 | 证据 | 影响 | 建议 | 验收 |
|---|---|---|---|---|---|---|
| MH-01 | P1 | 布局完全无响应式断点 | `ConsoleLayout.astro` `.shell { grid-template-columns:220px 1fr; min-height:100vh }`，全文件无 `@media`；`.content max-width:1280px` | 768px 以下侧栏仍占 220px，内容区被压缩；320px 几乎不可用；登录页同样无断点 | 增加 1024/768 断点：≤1024 侧栏可折叠，≤768 顶部横向导航 + 内容全宽；`login-card` 改 `width:min(360px, 100%)` | 320/768/1280 三档无页面级横向滚动；登录卡不溢出 |
| MH-02 | P1 | 导入抽屉缺少 dialog 语义与焦点治理 | `islands/Models.tsx` 约 482 行 `div.drawer-backdrop > div.drawer`，无 `role="dialog"`、`aria-modal`、`aria-labelledby`、焦点陷阱、Escape 关闭 | 读屏不知道进入抽屉；Tab 可逃到背景表格；Esc 无法关闭 | 改为 `role="dialog"` + `aria-modal="true"` + 标题关联；打开时聚焦首个 checkbox/关闭按钮；Tab 循环；Esc/遮罩关闭；关闭后焦点回触发按钮 | 键盘完成“打开导入抽屉→选择模型→确认”，焦点不逃出；Esc 可关闭 |
| MH-03 | P1 | 触控目标偏小 | `.btn { padding:6px 14px }` 实际约 29px；`.icon-btn { width:26px; height:26px }`；`nav-item` 9px 10px | 移动端/触屏误触；低于 44×44 | 移动端 `.btn`/`.icon-btn` 提升到 40–44；图标按钮扩大命中区；保留桌面紧凑尺寸 | 768px 以下主要操作 ≥44 高；图标按钮命中区 ≥40 |
| MH-04 | P1 | 无 `:focus-visible`、无 reduced-motion | `tokens.css` 无 focus 规则；`.spin` 无限旋转无降级；页面无 `prefers-reduced-motion` | 键盘焦点依赖浏览器默认，深色背景下弱；前庭敏感用户无法关闭旋转 | 加全局 `:focus-visible` 2px `--data` 焦点环；为 `.spin` 加 reduced-motion 静态替代 | 键盘遍历有可见焦点；减少动态时 spinner 不旋转 |
| MH-05 | P2 | 表格在移动端无横向滚动容器/列优先级 | 页面表格直接渲染，未统一 `.table-wrap`；无 `aria-sort` | 窄屏表格溢出；排序状态读屏不可知 | 所有表格包 `overflow-x:auto` 容器；可排序列加 `aria-sort`；移动端隐藏低优先级列 | 320px 表格可横向滚动；排序列有 `aria-sort` |
| MH-06 | P2 | 字号偏小、`ink-faint` 过度使用 | 全局 `font-size:14px`；`th` 12、`tag` 11、`.mini-field` 11、大量 `--ink-faint` 次要文本 | 次要信息可读性弱；低视力用户难辨 | 辅助文本 ≥12；`ink-faint` 仅用于非关键装饰；关键状态用 `ink-dim` | 关键字段 ≥12px 且对比度 ≥4.5:1 |
| MH-07 | P2 | 登录页固定 360px 宽 | `pages/login.astro` `.login-card { width:360px }` | 320px 视口溢出 | 改 `width:min(360px, 100%)`，外层 `padding:16px` | 320px 视口无横向滚动 |
| MH-08 | P2 | 导航当前态只靠样式 | `ConsoleLayout.astro` `class:list active`，无 `aria-current` | 读屏不知道当前页 | 加 `aria-current="page"` | 导航当前项有 `aria-current` |

## 正面证据

- `AsyncState.tsx` 三态完整：loading `role="status"`、error `role="alert"` + 重试、empty `role="status"`。
- `Models.tsx` 的错误区 `role="alert"`；模型列表 checkbox 使用 `label` 包裹。
- `tokens.css` 具备完整色板、间距/字号/圆角/阴影/bevel/hair；`ConsoleLayout` 导航有 active 样式。
- `login.astro` 错误区有 `role="alert"`，label 包裹 input，基本可用。

## 建议实施顺序

1. **MH-01 响应式壳层 + 登录卡**：决定产品是否支持移动端；若不支持，明确最小宽度。
2. **MH-02 抽屉 dialog 化**：影响模型导入核心流程。
3. **MH-03/MH-04 触控与焦点**：低成本全局。
4. **MH-05–MH-08 表格、字号、导航语义**。

## 待确认

- model-hub 管理台是否需要在手机/平板上操作？若只支持桌面，MH-01 可降为 P2，但仍需处理 1024 笔记本宽度。
- 导入抽屉的 720px 宽度在 768px 视口可显示，但 320px 下 `max-width:92vw` 仍可用；焦点治理是主要问题。

## 本轮修复状态（2026-12-02）

| 编号 | 状态 | 落地内容 |
|---|---|---|
| MH-01 | 已修复 | `ConsoleLayout.astro` 增加 1024 断点：单列网格、侧栏变顶部粘性横向导航、内容全宽；480 以下收紧内边距。`html/body overflow-x:hidden`；窄屏表格由 `.panel` 横向滚动承载，表格 `min-width:640px`。 |
| MH-02 | 已修复 | `ImportDrawer` 改为 `role="dialog"` + `aria-modal="true"` + `aria-labelledby`；打开聚焦关闭按钮，Tab/Shift+Tab 循环，Escape 与遮罩关闭，关闭后焦点归还触发按钮，背景滚动锁定；触发按钮加 `aria-haspopup="dialog"`。 |
| MH-03 | 已修复 | ≤1024 断点 `.btn`、`.icon-btn`、`.nav-item` 最小高度 44px；≤640 `.icon-btn` 为 44×44，抽屉分组项 44px。桌面保持紧凑尺寸。 |
| MH-04 | 已修复 | `tokens.css` 增加全局 `:focus-visible` 2px `--data` 焦点环；`prefers-reduced-motion: reduce` 将动画/过渡压至 0.01ms，`.spin` 停止旋转。 |
| MH-05 | 已修复 | 窄屏所有 `.panel` 成为横向滚动容器，表格保留 640px 最小宽度，320/375 页面级无横向滚动。模型表补齐排序：名称/厂商/单价三列表头可点，按 asc → desc → 还原 API 顺序循环，`th` 同步输出 `aria-sort`；单价按模态对应单位取数（文本/嵌入 input、图片 per_image、视频 per_second、音频 per_kilo_char），无价行始终置底。排序逻辑抽到 `modelSort.ts` 并由 7 个单测覆盖。 |
| MH-06 | 已修复 | `.tag`、`.mini-field span`、`.mini-hint` 从 11px 提升到 12px；表格与关键字段维持 12px 以上，状态色保持令牌值。 |
| MH-07 | 已修复 | 登录卡改为 `width:min(360px,100%)`，外层 16px 内边距；320 视口卡片 288px，无溢出。 |
| MH-08 | 已修复 | 导航当前项输出 `aria-current="page"`。 |

补充修复：`ConsoleLayout` 增加“跳到主要内容”跳转链接与 `main id`；Assignments 的项目选择、日预算输入，以及 Knowledge 的文件输入补齐可访问名称，消除非评审页面已有的 axe 违规。

验收证据：`check:tokens` 通过；`npm run typecheck` 0 error；`npm run lint` 通过；`npm test` 49 文件 425 测试通过；`npm run build -w @model-hub/web` 通过。Playwright 1280×900、1024×768、375×812：抽屉 dialog/labelledby 成立、10 个可聚焦项 Tab 循环不逃逸、Escape 关闭且焦点回触发按钮，页面 `scrollWidth` 等于视口；320 登录页无横向滚动。axe WCAG 2A/AA 在 `/providers`、`/models`、`/projects`、`/assignments`、`/knowledge`、`/costs`、`/billing` 均为 0 violations。

## MH-05 排序补口（2026-12-02 第四轮）

- `Models.tsx` 的名称、厂商、单价三列表头改为按钮，点击循环 `asc → desc → 不排序`；不排序时保持接口原顺序，`aria-sort` 分别为 `ascending`/`descending`/`none`。
- 排序实现抽到 `apps/hub/web/src/islands/modelSort.ts`，覆盖名称/厂商（按显示名，不是 id）、单价（按模态单位取值，缺失价置底）与状态机；`apps/hub/web/test/model-sort.test.ts` 7 例。
- `tokens.css` 增加 `.th-sort` 样式，保留表头字号、字重与 `:focus-visible` 焦点环；未改设计令牌块，`check:tokens` 通过。
- 验证：
  - `npm run typecheck`：31 文件 0 error / 0 warning；`npm run lint` 通过；`npm test` 50 文件 / 432 测试通过；`npm run build -w @model-hub/web` 通过。
  - Playwright（隔离 dev 实例 127.0.0.1:8792，数据为线上卷快照）：9 行模型，名称列点击三次依次 `none → ascending → descending → none` 且第三次恢复原始顺序；单价列 `ascending` 后无价行置底；无 pageerror。
  - axe WCAG 2A/AA：1280 与 375 均 0 violations；375 视口 `scrollWidth = innerWidth = 375`。
