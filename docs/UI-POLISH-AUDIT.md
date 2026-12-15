# 弦笺 2.x 全工作区 UI 审计与美化施工单

> - **记录日期**：2026-12-15（同日按维护者评审定案修订）
> - **适用版本**：StringNote / 弦笺 2.x（Rust / Tauri v2 + React 19 + Tailwind CSS v4）
> - **基线分支与提交**：`feat/ui-polish`（基于 `main` `a65f6cd`）
> - **审视模式**：Impeccable Refinement（精修模式，保留现有「暖纸 + 松木绿」工作室气质与高效乐手工作流）
> - **覆盖范围**：顶栏、模式轨、曲库侧栏、写谱编曲、六线谱编辑器、上琴练曲/伴奏、每日练功、指板与乐理（含乐理课/和弦解剖/律动/练耳/真歌扒谱）、设置、核心弹窗与双端（Windows 桌面 / Android 触控）适配
> - **核心验收北极星**：**谱面露出更多、常用操作没变绕、关键状态看得清**（不按换了多少组件或审计分数验收）
> - **参考约束**：[2.x 前端设计与验收](REACT-UI-DESIGN.md)、[工程规范](ENGINEERING-STANDARDS.md)

---

## 一、证据边界与评估来源

本次基线诊断由三路独立评估交叉印证：

1. **独立设计总监评审（Assessment A）**：脱离静态检测器锚定，从设计专属性、Nielsen 10 启发式、认知负荷、情绪曲线与 4 类乐手角色走查全工作区源码与组件架构。
2. **代码与样式量化审计（Assessment B - 静态）**：覆盖 `app/Xianpu.Tauri/src` 全部 116 个非测试 TS/TSX 文件与 4 个 CSS 文件（2,029 行手写 CSS），含精确 WCAG 2.1 对比度计算及 `impeccable detect` 逐条源码核查。
3. **本地浏览器渲染巡检（Assessment B - 浏览器）**：在 Vite 开发预览（`http://127.0.0.1:1420/`）实测浅色/深色双主题 × 桌面宽屏（1440×900）、窄桌面（1024×768）、极窄竖屏（390×844）渲染。
   - **局限说明**：浏览器预览不含 Tauri IPC，无法新建真实多小节曲谱，且未挂载 `data-platform="android"`；Android 布局与触控问题基于 `src/platform/android-layout.css` 源码审计，**不代替 Android 真机或正式签名 APK 验收**。

---

## 二、基线评分（便于整改后复检对照）

### 1. Design Health Score（Nielsen 10 启发式）

| # | 启发式维度 | 基线得分 | 核心痛点与提分路径 |
|---|-----------|--------:|---|
| 1 | Visibility of System Status | **3 / 4** | 窄屏写谱隐藏曲名、BPM 非法值静默回退、调音锁定态与命中态同色（`F8, F17, F23 -> 4`） |
| 2 | Match System / Real World | **3 / 4** | 练耳标签写「五阶」实际为「六阶」、设置页泄露 `` `.sf2` `` 原始反引号（`F25, F31 -> 4`） |
| 3 | User Control and Freedom | **2 / 4** | 自定义分类与和弦按法仅右键可达（触屏断路）、律动小节卡不可键盘聚焦、命令面板截断 30 首（`F11, F15, F26, F33 -> 3`） |
| 4 | Consistency and Standards | **2 / 4** | 4 套弹窗壳、3 套 Select、16 种 TSX 字号 / 23 种 CSS 字号 / 15 种 CSS 圆角 / 10 种控件高度、Unicode 与 Lucide 混排、暗色对比度多处不达标（`F1–F5 -> 3`） |
| 5 | Error Prevention | **3 / 4** | 曲库底栏固定操作 `current` 易误删、自定义和弦移把位静默藏品、Android 按钮 28–38px 易误触（`F11, F35, F36 -> 4`） |
| 6 | Recognition Rather Than Recall | **2 / 4** | 写谱三层功能重复、练琴隐藏左键/右键/滚轮复合手势、曲库筛选平铺成墙、指板单屏 18+ 控件（`F10, F14, F20, F24 -> 3`） |
| 7 | Flexibility and Efficiency | **3 / 4** | 命令面板 30 首截断、六线谱编辑器首屏被设置表单占满、练耳缺快捷键、macOS 写死 `Ctrl`（`F16, F29, F33 -> 4`） |
| 8 | Aesthetic and Minimalist Design | **2 / 4** | 谱面干净但外围工作台 chrome 过载：顶栏 12 项、写谱 3 层、练琴双底栏 23+ 控件、指板占近半屏（`F7, F14, F20, F24, F28 -> 3`） |
| 9 | Error Recovery | **3 / 4** | 深色模式 `text-red-600` 仅 3.49:1、谱头非法值静默吞错、AI 导入未分步（`F5, F17, F32 -> 4`） |
| 10 | Help and Documentation | **2 / 4** | 快捷键速查卡漏写谱热键且缺可见入口、曲库空态无引导动作（`F12, F34 -> 3`） |
| **总分** | | **25 / 40** | **Acceptable（62.5%）** |

### 2. Technical Audit Score（工程 5 维审计）

| 维度 | 基线得分 | 量化关键事实 |
|---|---:|---|
| Accessibility | **2 / 4** | 暗色 `--brand` 4.23:1（hover 3.25:1）、白纸内 `text-muted-foreground` 2.54:1、`text-red-600` 3.49:1、`.settings-warning` 3.19:1、`.fretboard-caged-mark` 焦点环 1.61:1；`<div onClick>` 不可聚焦；多处纯图标按钮缺 `aria-label`；`prefers-reduced-motion` 覆盖不足 |
| Performance | **3 / 4** | 12 处 `React.lazy()` 优秀；冗余依赖 `react-resizable-panels`（0 引用）；全库 0 处 `React.memo`（`theory-studio.tsx` 悬停品格触发整树重渲染）；5 处 `transition-all` |
| Theming | **2 / 4** | 令牌定义之外存在 CSS 硬编码 **162 处**（`style.css` 87 / `theory-studio.css` 74 / `android-layout.css` 1 / `real-song-deck.css` 0）+ UI TSX 硬编码 **59 处** + Tailwind 调色板类 **94 处**；`#paper` 白纸缺独立浅色变量作用域 |
| Responsive Design | **2 / 4** | 容器查询（`@container`）与安全区适配扎实；但 Android 高频按钮普遍在 28–38px（<44px）、竖屏全指板格压至 13–24px + `7px` 字号；指板滑音缺触控策略；桌面极窄窗指板整页横滚 |
| Implementation Integrity | **2 / 4** | 产品专属性强（7 条 `impeccable detect` 告警中 **1 真 6 误报**）；但存在系统性字号/圆角/高度漂移（131+ 处 `<12px` 字号）、3 套 Select、4 套弹窗壳、57 处裸 `<button>`、8 处裸 `<textarea>` |
| **总分** | **11 / 20** | **Acceptable** |

### 3. `impeccable detect` 静态扫描核查记录（7 条：1 真 6 误报）

| # | 文件与行号 | 片段 | 核查结论 | 备注 |
|---|---|---|---|---|
| 1 | `src/components/theory-lessons.tsx:196` | `border-l-4` | **真问题** | 口诀卡已有全边框与浅底，去掉装饰性 `border-l-4` |
| 2 | `src/components/theory-studio.css:169` | `border-left: 2px solid #236b46` | 误报（附主题问题） | 实时六线谱播放游标，保留结构但将硬编码改为 `var(--brand)` |
| 3 | `src/components/theory-studio.css:398` | `border-inline-end: 1px solid` | 误报 | 乐理两栏结构分割线 |
| 4 | `src/components/theory-studio.css:406` | `border-inline-end: 1px solid` | 误报 | 乐理三栏左中分割线 |
| 5 | `src/components/theory-studio.css:410` | `border-inline-start: 1px solid` | 误报 | 乐理三栏中右分割线 |
| 6 | `src/components/theory-studio.css:347` | `border-inline-end: 4.5px` | 误报 | 吉他 0 品琴枕（Nut）专业表达 |
| 7 | `src/style.css:196` | `border-inline-end: 4px` | 误报（附重复定义） | 与 `theory-studio.css:347` 重复且含硬编码色值，后续合并清理 |

---

## 三、本轮必须守住的红线与硬工程约束

1. **核心验收标准（结果导向）**：以**谱面露出更多、常用操作没变绕、关键状态看得清**为准，不为了刷组件替换率或审计分数而盲目重造。
2. **谱面优先与可读性不动摇**：无论浅色或深色主题，谱纸维持高对比度与共享矢量排版（实时预览 / PNG / A4 PDF 一致）；选区、游标与浮层不得遮挡正在演奏的小节。
3. **高频操作不变麻烦**：纸面 `A–G`、`F2`、`Shift+Enter`、`Ctrl+S`、`TabEditor` 键盘录入、练琴一键播放/循环等核心工作流保持甚至缩短路径；宽屏顶栏保留明确的「保存」动作，不把手动快照藏进纯状态徽标。
4. **原生 `<dialog>.showModal()` Top-Layer 约束（严禁一刀切替换控件/浮层）**：
   - 现有弹窗使用原生 `showModal()`，位于浏览器 Top Layer；默认挂载到 `document.body` 的 Radix Portal 浮层会被弹窗遮挡或无法点击。
   - **禁止**把所有 `NativeSelect` 一刀切改为 `StudioSelect`，也**禁止**盲目将所有浮层全换成 Radix Portal。
   - 策略：**先统一 `NativeSelect` 与 `StudioSelect` 的视觉外观**（高度、圆角、边框、字号、焦点环、下拉图标对齐）；仅在非 Top-Layer 或已验证容器挂载的浮层上渐进收敛，并**逐类验证焦点、关闭后回焦、`Escape` 与 Android 系统返回键**。
5. **弹窗紧凑重排原则**：弹窗优先通过合理信息分组与紧凑重排解决布局问题，**不靠撑满全屏或堆砌超长纵向滚动救场**。
6. **键鼠、触屏与真实对照验收红线**：
   - Android 差异继续收敛在 `src/platform/android-layout.css` 与平台入口，不意外改变 Windows 快捷键与工作流；触屏路径不得依赖右键、悬停或 Shift。
   - 390px 纯桌面浏览器预览未启用 Android 平台布局，**不得当作 Android 验收**。前后对照必须使用**同一份完整合成曲谱**（隔离数据，不含真实用户曲库），覆盖：**浅色/深色、Windows 宽窗与窄窗、Android 竖屏与横屏**，并重点检视**弹窗打开后、软键盘弹出后、练琴播放中**三个动态状态，且如实标注模拟环境与真机验证的证据边界。
7. **声学与乐理专业感保留**：0–17 品真实渐缩品距双木色指板、CAGED/3NPS/三弦组/壳和弦联动、共享音频输出时钟不降级；Android 竖屏指板保留且不加横向滚动。

---

## 四、全工作区问题清单与施工勾稽表（`F1`–`F38`）

### 0. 前置高危修复（Phase 0 · 不等设计系统收口，最先落地）

- [x] **F11 [P0 · 侧栏误删与触屏断路]** `src/components/library-category-menu.tsx:29-37`、`src/components/library-sidebar.tsx:138-145, 237-251`
  - **问题**：底栏 `.studio-library-actions`（含「删除」）固定操作当前打开的 `current` 曲谱，而非用户正在筛选浏览的那一行，极易误删；自定义分类改名/删除仅绑定右键 `ContextMenu`，Android 触屏与纯键盘用户不可达。
  - **修复（定案 1A）**：移除侧栏底部 4 格操作条；删除、改名、复制全部归入对应曲目的行菜单，**删除确认弹窗明确写清曲名**；触屏直接显示 `···`，桌面端保证键盘可聚焦（`focus-within` / `focus-visible`）而不只靠 `:hover`；补齐自定义分类的显式触屏/键盘管理入口。
- [x] **F33 [P1 · 命令面板 30 首截断]** `src/components/command-palette.tsx:49-120`、`src/components/studio-header.tsx:365`
  - **问题**：`songs.slice(0, 30)` 在搜索前硬截断，曲库超过 30 首时第 31 首及之后完全搜不到；macOS 快捷键标签硬编码显示 `Ctrl`。
  - **修复**：改为先全量按关键词过滤再截取显示前 30 条（有剩余匹配时给出清晰提示）；按平台动态渲染 `⌘` / `Ctrl`。

### A. 设计系统基座（Phase 1）

- [x] **F1 [P1 · 基座]** `src/style.css:96-103, 537-545, 774-808`、`src/components/ui/button.tsx:22-31`
  - **问题**：CSS 存在前后自相覆盖补丁，导致全站离散出 16 种 TSX 字号 + 23 种 CSS 字号（131+ 处 `<12px`）、15 种 CSS 圆角、10 种控件高度。
  - **修复**：在 `:root` 固化单源 Operate Mode 阶梯令牌（圆角 `--radius-sm/md/lg/xl`、语义色、Dock 令牌），清理重复覆写段，统一收口回 `ui/` 原语。
- [x] **F2 [P1 · 弹窗]** `src/components/studio-dialog.tsx`、`tab-workbench.tsx:26`、`tuner.tsx:302`、`share-panel.tsx:124`、`harmony-assistant.tsx:21`、`shortcuts-dialog.tsx:56`、`ai-import.tsx:86`
  - **问题**：全站存在 4 套不统一弹窗外壳与页头；多个子面板在 `<StudioDialog>` 内重复套壳产生双边框与双阴影；`TabWorkbench` 独立写裸 `<dialog>`。
  - **修复**：移除 `HarmonyAssistant`/`SharePanel`/`ShortcutsDialog` 内重复外框阴影，将 `TabWorkbench` 纳入 `StudioDialog` 并统一 `.tool-dialog-head` 头部；弹窗优先紧凑重排。
- [x] **F3 [P1 · 控件外观统一，非一刀切替换]** `tab-editor.tsx`、`backing.tsx`、`ai-import.tsx`、`tuner.tsx`、`score-arrangement.tsx`、`theory-studio.tsx`
  - **问题**：同时混用 `NativeSelect`（42 处）、`StudioSelect`（18 处）、裸 Radix `Select`（5 处），视觉高度/圆角/边框不统一。
  - **修复（按 Top-Layer 约束修订）**：**不做全局替换**。统一 `NativeSelect`（含 `xs` 尺寸）与 `StudioSelect` 视觉令牌与外观；`<dialog>.showModal()` 内部保持原生 `NativeSelect` 避免 Portal 被 Top-Layer 压住；补齐共享 `ui/textarea.tsx`。
- [x] **F4 [P2 · 图标]** `studio-header.tsx`、`library-sidebar.tsx`、`paper-editor.tsx`、`score-arrangement.tsx`、`tab-editor.tsx`、`theory-groove.tsx`、`ear-trainer.tsx`、`harmony-assistant.tsx`、`real-song-deck.tsx`
  - **问题**：按钮文案中大量手写 Unicode 符号（`▾`、`☆`、`★`、`▶`、`■`、`↻`、`◎`、`«`/`»`）与 Lucide 图标混排，基线和粗细不协调。
  - **修复**：高频入口（顶栏、曲库、写谱工具栏、段落编排、律动、练耳、真歌扒谱）替换为 Lucide 矢量图标。
- [x] **F5 [P1 · 主题/对比度]** `style.css:50-70, 336, 653`、`score-paper-stage.tsx:144`、`library-row-menu.tsx:25,30`、`library-category-menu.tsx:34,50`、`paper-editor.tsx:596`、`score-arrangement.tsx:341,377`、`tuner.tsx:421`、`theory-groove.tsx:278`、`theory-lessons.tsx:251`
  - **问题**：暗色 `--brand` 4.23:1（hover 3.25:1）、`--danger` 4.48:1、8 处 `text-red-600` 暗色仅 3.49:1、亮色 `.settings-warning` 仅 3.19:1、白纸内 `text-muted-foreground` 仅 2.54:1、`.paper-lyric-form` 深色下白底浅字；主 CTA 在松绿与黑白反色间漂移；`ui/badge.tsx` 闲置。
  - **修复**：调优暗色 `--brand` / `--danger` / 亮色 `--warning` 对比度；为 `#paper` 声明独立浅色变量作用域；全站 `text-red-600` 替换为 `text-destructive`；主 CTA 统一品牌松绿。
- [x] **F6 [P2 · 主题]** `src/style.css:687-755`
  - **问题**：`.practice-dock` 存在约 20 处独立硬编码深色值，深色模式下边界易与 `#111215` 融混；`.practice-backing-loop-state` 字号仅 `10px`。
  - **修复**：抽离 `--dock-bg` / `--dock-surface` / `--dock-border` / `--dock-ink` / `--dock-control-*` 语义令牌，修复深色 Dock 内「分段练习」「伴奏设置」白底对比度缺陷，辅字提升至 `11.5px`。
- [x] **F22 [P1 · 控件]** `practice-dock.tsx:179`、`theory-drill.tsx:632`、`theory-workbench.tsx:221`
  - **问题**：裸 `.picker` 透明文件输入覆盖方案样式分裂（`TheoryWorkbench` 呈无边框裸文字）。
  - **修复**：封装统一 `<FilePickerButton>` 替换三处裸 `.picker`。

### B. 顶栏、模式轨与曲库侧栏（Phase 2 · 重点验收对象）

- [x] **F7 [P1 · 顶栏]** `src/components/studio-header.tsx:177-385`
  - **问题**：写谱顶栏塞满 12 项；常规按钮 `32px` 与撤销/重做图标钮 `28px` 形成高度阶梯落差；左端 `曲库 (N)` 与最右 `#toggle-focus` 重复且后者在非曲库视图下状态脱节。
  - **修复（定案 2 A/B 混合）**：统一单行 `46px`（桌面）/ `54px`（Android）与按钮高度 `32px`；去掉右侧重复 `#toggle-focus`；「编排 ▾」回写谱工具栏；**宽屏保留清晰明确的「保存」按钮**（深浅色均高对比度可见）。
- [x] **F8 [P1 · 顶栏窄窗]** `src/style.css:396-413`、`src/components/studio-header.tsx:252-255`
  - **问题**：`<=1200px` 隐藏 `.studio-context` 导致写谱丢失曲名；`.studio-header-actions { flex-wrap: wrap }` 在窄桌面折成两行挤压谱面。
  - **修复**：锁定顶栏单行不折行，1024px 窄桌面保留曲名且不换行。
- [x] **F9 [P1 · 顶栏无障碍]** `src/components/studio-header.tsx:241-246, 378-381`
  - **问题**：撤销、重做等纯图标按钮仅设 `title`，缺 `aria-label` 与图标 `aria-hidden="true"`。
  - **修复**：补齐 `aria-label` 与 `aria-hidden="true"`。
- [x] **F10 [P1 · 侧栏]** `src/components/library-sidebar.tsx:98-170`
  - **问题**：筛选区将全部/收藏/伴奏/自定义分类/排序/新建分类平铺折行成按钮墙；搜索框 placeholder（`搜索歌名、原唱、歌词或和弦…`）在默认 244px 侧栏被硬截断；头部「创建副本」纯图标难辨识。
  - **修复**：筛选区收敛为两行（顶行全部/收藏/伴奏 + 次行分类下拉与排序），支持在分类菜单内直接重命名/删除自定义分类；缩短搜索占位符避免截断；副本归入行菜单。同屏可见曲目数由 6.5 首提升至 10 首（1440px）/ 4.5 首提升至 7.5 首（1024px）。
- [x] **F12 [P2 · 侧栏空态]** `src/components/library-sidebar.tsx:229-234`
  - **问题**：无匹配搜索结果或空库仅展示纯文本，无引导动作。
  - **修复**：搜索空态加「清除筛选」按钮；空库加「新建空白谱」快捷入口。
- [x] **F13 [P2 · 模式轨]** `src/components/studio-header.tsx:410-431`、`src/style.css:368-385, 784-786`
  - **问题**：模式轨 4 断点高度跳跃（60/54/48/38px）；`.studio-modes button:hover` 覆盖 `[aria-pressed=true]` 浅绿底造成“双高亮”视觉错觉；精简态纯图标辨识不足。
  - **修复**：收敛尺寸并补 Tooltip（含 `Ctrl+1~4` / `⌘1~4`）与底端 `?` 快捷键入口；显式锁定 `button[aria-pressed=true]:hover` 保持 `--tint` 底色。

### C. 写谱编曲与六线谱编辑器（Phase 3）

- [x] **F14 [P1 · 写谱工具带]** `compose-toolbar.tsx:127-334`、`score-header.tsx:103-151`、`studio-header.tsx:257-292`
  - **问题**：顶栏 + 写谱工具栏 + 谱头三层叠压，且「顺畅把位」「移调」「六线谱」多处重复。
  - **修复**：承接从顶栏迁回的「编排 ▾」，移除重复「顺畅把位」按钮，紧凑化工具带与和弦条（窄窗横向滚动不折行且固定右侧「＋ 加和弦」「按法」）。`#paper` 顶部上移 37px（1440px）/ 78px（1024px），叠加谱头紧缩累计多露 52–93px 谱面。
- [x] **F15 [P1 · 自定义和弦触屏断路]** `compose-toolbar.tsx:269-297`
  - **问题**：常用和弦按钮的自定义左手按法与移除仅绑定右键 `ContextMenu`。
  - **修复**：在和弦条右侧常驻「按法」下拉菜单，触屏与键盘可直接编辑当前和弦按法或管理本调自定义和弦。
- [x] **F16 [P1 · 六线谱编辑器]** `tab-editor.tsx:691-1392`
  - **问题**：常驻展开的「谱段设置」表单占满首屏，挤出六线谱预览与 6 弦网格；顶部与底部 `<details>` 存在大量重复表单。
  - **修复（定案 3A）**：宽屏重构为「左：六线谱预览 + 6 弦网格 + 快捷品位，右：当前格检查器（音符技巧/节奏表情/小节工具 Tab）」；窄屏检查器按需展开；「谱段设置」收进顶部按钮，打开先见谱。**已实操纯键盘完整录完第 3 小节 8 拍（含揉弦与附点）通过。**
- [x] **F17 [P1 · 谱头反馈与深色冲突]** `score-header.tsx:60-120`、`android-layout.css:588-608`
  - **问题**：非法 BPM / 空曲名失焦静默回退无提示；Android 深色模式下白纸 `#paper` 顶部嵌出深灰控件胶囊。
  - **修复**：增加失焦回退轻量提示；通过 `#paper` 浅色作用域彻底消除 Android 深色白纸内黑条冲突。
- [x] **F18 [P2 · 空态谱面]** `score-paper-stage.tsx:150-192`
  - **问题**：空白起手 3 张卡片缺 `focus-visible` 焦点环，底部第 4 链接与第 1 卡片回调重复。
  - **修复**：补 `focus-visible` 焦点环、移除重复第 4 链接。
- [x] **F19 [P2 · 段落编排]** `score-arrangement.tsx:42, 165-213`
  - **问题**：单行右侧按钮密集；手写 `<textarea>` 缺焦点环；删除项硬编码 `text-red-600`。
  - **修复**：按钮与图标收口、替换 `text-destructive`。

### D. 练琴、伴奏、练功、指板与乐理（Phase 4）

- [x] **F20 [P1 · 练琴控制坞与双底栏]** `practice-dock.tsx:103-197`、`backing.tsx:874-1114`、`app.tsx:1385-1391`
  - **问题**：悬浮深色 Dock 与 32px 状态栏双层堆叠；顶栏与 Dock 重复出现「调音」；播放进度时间在 Dock 右侧轻微裁切。
  - **修复**：非全屏桌面练琴隐藏 Dock 内重复「调音」按钮；紧凑化 Dock 高度与宽度并修复进度时间 `0:00.00 / 3:36.00` 裁切（桌面练琴可见谱面占比由 92% 提至 94%）；保留桌面底栏缩放/滚速/跟拍快捷调整不退步。
- [x] **F21 [P1 · 浮层避障与层级验证]** `backing.tsx:867,934,999,1048`、`practice-dock.tsx:139`
  - **问题**：音量浮层无视口碰撞避障；深色 Dock 内手写浮层需保证对比度与键盘关闭。
  - **修复（按 Top-Layer 约束修订）**：`PracticeDock` 音量弹层迁至 Radix `Popover` 自动碰撞避障；`Backing` 伴奏弹层标定 `data-dock-popover` 隔离深色按钮样式并保留外点与 `Escape` 关闭回焦。
- [x] **F23 [P2 · 调音器]** `tuner.tsx:371-397`
  - **问题**：自动识别命中弦与手动锁定单弦共用完全相同样式。
  - **修复**：锁定弦增加 `Lock` 图标与「已锁定」徽章，统一主按钮为品牌松绿。
- [x] **F24 [P1 · 共享指板头]** `theory-studio.tsx:588-689`、`theory-studio.css:169,290-291`
  - **问题**：指板顶部两行 18+ 控件叠加指板本体占去近半屏；暗色 `.fretboard-caged-mark` 焦点环对比度仅 1.61:1、多处硬编码色值。
  - **修复**：桌面指板头次要控件（木色/音色/同步/静音）收拢进 Radix `Popover`「设置」，移除冗余「返回谱面」；修复暗色焦点环与活游标令牌。
- [x] **F25 [P1 · 练耳一致性]** `theory-studio.tsx:578,952`、`ear-trainer.tsx:28-35,289,300`
  - **问题**：标签写「五阶练耳训练」但实际为 6 阶且 `aria-label` 写「六阶」；进入练耳页出现两个「5 分钟热身」按钮。
  - **修复**：统一文案为「六阶练耳训练」，在练耳页隐藏顶栏重复热身入口。
- [x] **F26 [P1 · 律动无障碍]** `theory-groove.tsx:321-349,385-410,449-473`
  - **问题**：和弦小节卡为不可聚焦 `<div onClick>` 且嵌套仅 10×15px 的裸 `×` 删除钮；套路/织体原生 `<button>` 缺焦点环。
  - **修复**：改为语义 `<button>` + 独立同级 `size-6` 删除钮（补 `aria-label`），图标统一换 Lucide。
- [ ] **F27 [P2 · 每日练功]** `theory-drill.tsx:766-858`、`theory-studio.css:223-224`
  - **状态**：已接入 `<FilePickerButton>`；39 课目录列宽与布尔控件进一步整理可留作后续小迭代（不影响本轮主工作流）。
- [x] **F28 [P2 · 乐理课去重]** `theory-lessons.tsx:169-196,291-316`
  - **问题**：中栏步骤条与右栏「本课步骤导览」完全重复、双份「下一课」按钮；L196 口诀卡多余 `border-l-4`（`impeccable detect` 真问题）。
  - **修复**：删除右栏重复步骤与重复「下一课」，移除 `border-l-4`（`impeccable detect` 真问题归零），修正 `transition-all`。
- [x] **F29 [P2 · 练耳快捷键 & 和弦解剖]** `ear-trainer.tsx:292-301,426-443`、`theory-workbench.tsx:89-203`
  - **问题**：练耳缺 `Space` 重听与 `1–6` 快捷作答；Unicode 图标混排。
  - **修复**：补齐练耳 `Space` / `1–6` / `Enter` 快捷键与焦点环，替换 Lucide 图标；和弦解剖接入 `FilePickerButton`（7 项范围进一步分组可按需后续微调）。
- [x] **F30 [P2 · 真歌扒谱]** `real-song-deck.tsx:450-452,575-605`、`real-song-deck.css:2,7`
  - **问题**：播放按钮用 Unicode 符号；窄屏 12 列 Chroma 柱单列仅 ~24px 难触控。
  - **修复**：换 Lucide 图标；窄屏切换 `grid-cols-6 sm:grid-cols-12` 触控网格。

### E. 设置、核心弹窗、双端触控与性能收尾（Phase 5）

- [x] **F31 [P1 · 设置]** `settings-panel.tsx:202-229,335,417,488`
  - **问题**：L335 正文露出未解析反引号 `` `.sf2` ``；左侧 `tablist` 缺方向键导航。
  - **修复**：修正反引号为纯文本 `.sf2`；补齐 `ArrowUp/Down/Home/End` 键盘导航。
- [x] **F32 [P1 · AI 导入与分享弹窗]** `ai-import.tsx:86-158`、`share-panel.tsx:84-172`
  - **问题**：`AiImport` 复制提示词无已复制确认态；`SharePanel` 分享/导入同屏混排且 `useEffect` 缺依赖。
  - **修复**：`AiImport` 接入共享 `Textarea` 与 2s 已复制态；`SharePanel` 拆为「导出分享 / 导入曲谱」双 Tab 紧凑重排并修复 `useEffect` 依赖。
- [x] **F34 [P2 · 快捷键弹窗]** `shortcuts-dialog.tsx:10-70`
  - **问题**：遗漏纸面写谱常用热键；关闭按钮缺 `aria-label`；主界面缺可见 `?` 入口。
  - **修复**：补全写谱快捷键分区与关闭 `aria-label`，桌面模式轨底端新增「快捷键」入口。
- [x] **F35 [P2 · 自定义和弦弹窗]** `add-palette-chord.tsx:202-286`
  - **问题**：网格高度偏小；移动 `baseFret` 导致已选品位滑出 5 品视窗时无提醒。
  - **修复**：放大点击网格按钮热区，新增视窗外已选品位提示与一键跳回按钮。
- [x] **F36 [P1 · Android 触控与指板把位地图]** `android-layout.css:104-630`、`theory-studio.tsx:881-892`
  - **问题**：Android 高频按钮被压至 28–38px；竖屏全指板格压至 13–24px + `7px` 字号难以点触。
  - **修复（定案 4B）**：提升 Android 触控阶梯至 38–42px+；**Android 竖屏指板「全览地图」零横滚（`overflowX=0`），点选任意品位区间即进入 6 品窗口清晰试听/操作，并提供一键「返回全览」按钮**。
- [x] **F37 [P1 · 桌面窄窗]** `style.css:409-413,768-771,888-906`、`app.tsx:1385-1391`
  - **问题**：桌面分屏窄窗顶栏折行、极窄窗指板引发整页横滚。
  - **修复**：锁定顶栏单行、工具带容器窄窗自适配、桌面指板容器限制不撑爆整页（全场景 `overflowX=0`）。
- [ ] **F38 [P2 · 性能与减弱动效]** `package.json:27`、`theory-studio.tsx`、`style.css`
  - **状态**：已补全全局 `@media (prefers-reduced-motion: reduce)` 与收敛 `transition-all`；`react-resizable-panels` 未贸然从 `package.json` 删除以保持 `package-lock.json` 零漂移，指板单元格 `React.memo` 留作后续性能专项。

---

## 五、六阶段实施与真实对照验收路线图

| 阶段 | 主题 | 涵盖编号 | 阶段验收标准 |
|---|---|---|---|
| **Phase 0（前置）** | 高危交互缺陷优先止血 | `F11, F33` | 曲库移除底栏操作条，删除/改名/复制全入行菜单且删除确认写清曲名，触屏直出 `···`、桌面键盘可聚焦；分类管理触屏/键盘可达；命令面板先全量搜索再截前 30 条并区分 `⌘`/`Ctrl`；`npm test` & `npm run build` 通过 |
| **Phase 1** | 共享设计系统基座收口 | `F1–F6, F22` | 字号/圆角/高度/色彩令牌单源化；暗色与 `#paper` 对比度 ≥4.5:1；`StudioDialog` 壳统一且紧凑重排；`NativeSelect`/`StudioSelect` 视觉统一且遵守 `showModal()` Top-Layer 约束；`Textarea`/`Badge`/`FilePickerButton`/Lucide 图标统一 |
| **Phase 2** | 顶栏、模式轨与曲库侧栏重构（重点） | `F7–F10, F12–F13` | 顶栏单行 52px、32px 统一高度、删 `#toggle-focus`、编排回工具栏、**宽屏保留明确「保存」**、窄窗不折行且保曲名；模式轨无 hover/选中错觉；侧栏两行清爽筛选 + 搜索文案无截断 + 空态引导 |
| **Phase 3** | 写谱编曲与六线谱编辑器升级 | `F14–F19` | 写谱工具带去重并显著抬高谱纸；自定义和弦触屏可管理；`TabEditor` 宽屏左谱+右检查器、窄屏按需展开检查器、打开先见谱；**实操键盘录完一个小节通过**；Android 深色白纸谱头无冲突 |
| **Phase 4** | 练琴、练功、指板与乐理任务布局升级 | `F20–F21, F23–F30` | 练琴去双底栏叠压与重复调音、无隐蔽右键手势、浮层逐类验收焦点/回焦/Esc/返回键；指板头单行收拢释放高度；乐理课去重与去 `border-l-4`；练耳/律动/扒谱补齐快捷键与无障碍 |
| **Phase 5** | 设置、核心弹窗、Android 把位地图与全量对照验收 | `F31–F32, F34–F38` | 设置反引号与方向键导航修复、弹窗紧凑重排；Android 44/38px 触控阶梯 + 指板全览地图点击进 6 品窗并可一键回全览（不横滚、不移除指板）；清理未用依赖与指板 `React.memo`；执行完整前后对照验收矩阵 |

### 真实曲谱前后对照验收矩阵（Phase 0 前留基线，各阶段与收尾复验）

- **统一测试样本**：同一份完整合成曲谱（含多段落、歌词和弦、六线谱片段、伴奏绑定态，运行于隔离数据环境，不含真实用户曲库）。
- **必须覆盖的场景维度**：
  1. **主题**：浅色模式 + 深色模式；
  2. **Windows 桌面**：标准宽窗 + 窄窗（含 125% / 150% 缩放检查）；
  3. **Android 平台布局**（真正启用 `data-platform="android"` 平台态，非 390px 桌面壳）：竖屏 + 横屏；
  4. **三大高风险动态态**：**弹窗打开后**、**软键盘弹出后**、**练琴播放中**；
  5. **交互必验项**：`TabEditor` 用纯键盘完整录完一个小节；各类弹窗与浮层的焦点进入、关闭后回焦、`Escape` 与 Android 系统返回键。
- **证据边界声明**：源码审计、CI、浏览器/WebView 模拟预览与 Windows 实机 / Android 真机（及正式签名 APK）分层记录，不把模拟预览当成真机全通过。

---

## 六、已确认的设计取舍定案

1. **曲库侧栏底部操作条（`F11`）** → **定案 A（前置 Phase 0）**
   - 移除底栏操作条；删除、改名、复制归入对应曲目的行菜单；删除确认明确写清曲名；触屏直接显示 `···`，桌面端键盘可聚焦、不只靠悬停；同步补齐自定义分类的触屏/键盘管理入口。
2. **顶栏收拢尺度（`F7 / F14`）** → **定案 A/B 混合**
   - 去掉右侧重复 `#toggle-focus` 曲库开关；「编排 ▾」回写谱工具栏；宽屏保留清晰明确的「保存」动作，不把手动快照藏进状态徽标。
3. **六线谱编辑器布局（`F16`）** → **定案 A**
   - 宽屏「左：谱面预览 + 6 弦网格 + 快捷品位，右：当前格检查器」；窄屏检查器按需展开；「谱段设置」进顶部齿轮弹窗，打开先见谱；验收必须实操用键盘录完一个小节。
4. **Android 手机竖屏指板「全览」（`F36 / F38`）** → **定案 B**
   - 全览定位为“把位地图”，点击区间进入 6 品窗口清晰试听/操作，并支持一键回全览；不加横向滚动，也不把指板拿掉。

---

## 七、本轮落地复检与同条件前后对照（隔离 35 首合成曲库）

### 1. 同条件版面指标对照（同一合成曲谱《松风晴日》，默认「适应」缩放：1440px 适应 126%–127%、1024px 适应 79%、390px 适应 44%，前后条件一致，零横向溢出）

| 场景（平台 / 主题 / 视口） | 顶栏高（前 → 后） | `#paper` 顶距（前 → 后） | 可见谱面高（前 → 后） | 直观变化 |
|---|---|---|---|---|
| Windows 宽窗 · 浅/深色 · `1440×900` · 写谱 | `56px → 46px` | `188px → 151px`（**-37px**） | `712px (79%) → 749px (83%)` | 叠加谱头紧缩，首屏多露 ~52px 谱面（完整露出第 2 句和弦图）；曲库同屏由 6.5 首增至 **10 首** |
| Windows 窄窗 · 浅/深色 · `1024×768` · 写谱 | `56px → 46px` | `262px → 184px`（**-78px**） | `506px (66%) → 584px (76%)` | 工具带由 4 行收紧且和弦条不折行，首屏多露 ~93px 谱面（完整露出第 2 句歌词）；曲库由 4.5 首增至 **7.5 首** |
| Windows 宽窗 · 浅/深色 · `1440×900` · 练琴播放中 | `56px → 46px` | `72px → 56px`（**-16px**） | `828px (92%) → 844px (94%)` | 修复深色 Dock「分段练习」白底白字与进度时间裁切；主歌第 1 句歌词完整露出不被 Dock 遮挡 |
| Android 模拟竖屏 · 浅/深色 · `390×844` · 写谱 | `55px → 55px` | `111px → 107px` | `504px (60%) → 504px (60%)` | 彻底消除深色模式下白纸 `#paper` 内「曲谱信息」黑条；曲库可见行由 6.5 首增至 **8 首** |
| Android 模拟竖屏 · 浅色 · `390×844` · 指板 4B | `55px → 55px` | — | `overflowX = 0` | 全览地图零横滚；点 8 品自动进入 6–11 品清晰窗，一键「返回全览」回到全览地图 |

### 2. 强制操作流与自动化验证结果

- **前端单测与构建**：`npm --prefix app/Xianpu.Tauri test` 全绿（含 `MACOS_PLATFORM_TESTS_PASS`、`TAURI_FRONTEND_TESTS_PASS`、`ANDROID_BACKGROUND_LIFECYCLE_PASS`、`ANDROID_FRETBOARD_WINDOW_PASS`、`ANDROID_LEARNING_WINDOW_PASS`、`ANDROID_OVERLAY_VIEWPORT_PASS`）；`npm --prefix app/Xianpu.Tauri run build`（`tsc --noEmit && vite build`）0 报错通过。
- **Impeccable 检测**：`impeccable detect --json --changed` 仅剩 6 条已核实的音游游标/琴枕/分栏线误报，原 1 条真问题（`theory-lessons.tsx:196 border-l-4`）已归零。
- **Phase 0 实走两例（通过）**：
  1. 打开 A 曲《松风晴日》→ 筛选到 B 曲《海边灯塔》→ 通过 B 行菜单点击删除 → 弹窗明确显示「确定从本地曲库删除《海边灯塔》？」（不含 A 曲名）→ 点取消后 35 首曲目完好且当前仍停留在《松风晴日》。
  2. 按 `Ctrl+K` 打开命令面板 → 搜索第 32 名曲目《深夜星轨》→ 回车打开，主谱面正确切换至《深夜星轨》。
- **六线谱纯键盘录谱验证（通过）**：打开《前奏指弹》时首屏同时可见六线谱预览、6 弦网格与右侧属性检查器；新增第 3 小节后纯键盘方向键 + 数字键 + `v`（揉弦）+ `.`（附点）完整录完 8 列音符并写入曲谱状态。
- **Android 4B 指板地图验证（模拟环境通过）**：`data-platform="android"`、`390×844`、`hasTouch: true` 下，全览地图 `data-android-fit="all"` 且 `overflowX = 0` → 点 8 品进入 `data-android-fit="position"`（6–11 品）→ 点「返回全览」回到 `all`。

### 3. 判官复核补修与三处专项预检

- **原生伴奏归属与只读元信息修复（Rust + 前端）**：
  - `crates/library/src/lib.rs` 新增只读 `Library::score_meta(id)`（仅查 `id / revision / title / favorite`，不碰音频文件、不激活播放）；`src-tauri/src/lib.rs` 暴露只读命令 `peek_library_score_meta(id)`。
  - `src-tauri/src/backing.rs` 在 `Backing` 结构体内与播放状态同锁维护 `score_id: Option<String>`，`activate` 覆盖的全部激活入口（打开、新建、复制、导入、绑/解绑伴奏、真歌导入）统一原子写入归属；`delete_library_score` 改调 `state.clear_if_score(id)`，在同一把 `Mutex<Backing>` 锁内判清，绝不先查后解锁。
  - `use-library-admin.ts` 对非当前曲目的删除确认、实际删除与收藏改走 `peek_library_score_meta`，完全不触发 `open_library_score`。
  - **四例原生伴奏回归验证（隔离临时曲库 + Windows 原生 WASAPI 实播）**：`cargo test --locked -p stringnote-tauri backing_ownership_tests -- --nocapture` 实测通过：`NATIVE_LOOP_REGRESSION_PASS pos_init=0.365s after_peek=0.444s after_fav=0.534s after_del_b=0.614s`，证明对非当前曲 B 做删除取消（`peek`）、收藏、实删期间 A 曲播放持续推进未中断；真删正在播的 A 曲时 `clear_if_score(A)` 立即停止旧伴奏并清空归属，切到 C 无残留播放。**边界说明**：上述日志停在 `0.614s`，尚未记录跨过 `0.8s → 0.2s` 的完整循环回跳，且无音频设备的 CI 运行器会自动跳过实播分支（CI 绿不等于实播过），合并前仍需在 Windows 原生窗口实走四例并录到一次完整回跳。
- **命令面板 200 上限文案**：`command-palette.tsx` 命中后端 `LIMIT 200` 上限时显示「显示前 30 首，请继续缩小范围」，不暗示已知总数。
- **三处专项预检与局部收口**：
  1. **窄窗和弦条（1024×768）**：新增仅溢出时显示的左右微移按钮，键盘 `Tab` 聚焦自动滚入视野（实测顺序到达 `D/F#`、`Gmaj7` 且左翻钮显现）。
  2. **六线谱编辑器（`1280×720` 布局预检）**：清除了旧 `.panel [data-slot="native-select-wrapper"] { width: 100% }` 造成的 4 行下拉堆积，谱段/小节栏收为单行内联排布，在 `1280×720` 预检中六线谱预览、全部 6 根弦、快捷品位、小节操作与右侧检查器（含节奏表情「保存本列节奏」）同屏完整可见无需滚动（**仅作布局预检，不替代 Windows 原生 150% DPI 实机验收**）。
  3. **Android 弹窗（模拟预检）**：AI 导入与自定义和弦弹窗底部主按钮改为吸底条，在 `390×480`（模拟软键盘）与 `844×390`（模拟横屏）下主操作可达、`Escape` 可关当前弹层（**仅作模拟预检，真机软键盘与系统返回键仍需真机验收**）。

### 4. 证据边界说明

- **已验证层级**：
  - 源码与静态检查：`cargo test --locked --workspace` 全绿、`cargo clippy --locked --workspace --all-targets -- -D warnings` 0 警告、`npm --prefix app/Xianpu.Tauri test` 全绿、`npm --prefix app/Xianpu.Tauri run build` 0 报错、`impeccable detect --json --changed` 真问题归零。
  - 原生音频引擎单测回归：Windows 本机隔离临时曲库 + 原生 `Library` / `BackingState` / WASAPI `Playback::start_backing` 实测确认操作 B 曲期间 A 曲进度持续推进（`0.365s → 0.614s`）、真删 A 曲立即停播并切 C 无残留（注：未记录跨 `0.8s → 0.2s` 完整回跳；无音频设备的 CI 仅覆盖同锁归属状态单测，不等于实播通过）。
  - 浏览器与模拟布局验证：本地 Chrome 隔离 35 首合成曲库同条件前后对比、Phase 0 两例、六线谱纯键盘录 8 拍、窄窗和弦条键盘滚动、`1280×720` 六线谱布局预检、以及启用 `data-platform="android"` 的 Android 模拟视口（竖/横屏、模拟软键盘、4B 指板地图与三类弹窗）。
- **尚未验证层级（明确分开门槛）**：
  - **合并前门槛（Windows 原生 Tauri 窗口实机走查）**：使用 `XIANPU_TAURI_DATA_DIR` 隔离曲库实际启动桌面应用，在界面实走 A 曲播放循环下对 B（删除取消/收藏/实删）和真删 A 的四项操作并确认观察到至少一次完整循环回跳；同时在 Windows 原生 150% DPI 下实走六线谱录入。
  - **发版前门槛（Android 真机与正式签名 APK）**：横竖屏下的真实软键盘弹出、系统返回键逐层关闭浮层、和弦/AI 导入/分享弹窗触控手感、16 KiB 对齐与前后台音频焦点。
