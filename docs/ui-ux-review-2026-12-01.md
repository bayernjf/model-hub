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
