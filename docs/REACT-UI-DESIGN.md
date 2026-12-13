# REACT-UI-DESIGN.md — 弦笺 (StringNote) React + Tauri UI 设计与前端优化方案

> 本文档承接根目录 [`DESIGN.md`](../DESIGN.md)（.NET WPF 视觉规范）的核心美学，面向 `app/Xianpu.Tauri/`（React 19 + Tailwind CSS v4 + shadcn/ui + Radix UI）升级为**现代跨平台桌面工作室设计方案**，并给出明确的前端重构、依赖选型与分阶段优化路线。

---

## 1. 现状诊断：为什么当前 React 版体验还没有明显超越 .NET 版？

结合当前 `codex/tauri-spike` 工作树实测，功能迁移已完成主体，但前端视觉与交互仍落后于 React 技术栈应有的水准，核心原因有 6 点：

1. **样式双轨混战（55 KB 手写 CSS 挤压 Tailwind v4）**
   - `src/style.css`（31.5 KB）+ `theory-studio.css`（19.6 KB）+ `real-song-deck.css`（3.7 KB）共积压了 **55 KB 未分层手写 CSS**，与 Tailwind v4 工具类和 `shadcn/ui` 组件混用，导致不同面板圆角、字号、边框色、悬停态各自为政。
2. **原生浏览器控件与彩色 Emoji 破坏“专业乐器工作室”质感**
   - 伴奏音量、节拍器音量、进度条等仍存在浏览器原生 `<input type="range">`（呈现刺眼的 Windows 默认亮蓝滑块），与松林绿 `#236B46` 主题冲突；
   - 多个 Tab / 按钮中仍残留系统彩色 Emoji（`⚡ 👂 📖 🎛 🎧 🎸`），违背 `DESIGN.md §1` 禁令。
3. **缺少现代桌面应用应有的交互反馈与动效**
   - 错误与成功提示仍主要挤在左下角 12px 状态栏，无全局浮层 Toast（无法附带「撤销」快捷按钮）；
   - 弹窗、下拉菜单、工作区切换全为瞬切，缺少克制的微动效与层级景深；
   - 缺少键盘优先的 **`Ctrl+K` 命令面板**（React 相对 WPF 的天然效率优势未发挥出来）。
4. **巨石组件与主包体积膨胀**
   - `src/app.tsx` 高达 **2,555 行**、`src/components/tab-editor.tsx` 高达 **1,339 行**，大量弹窗/设置/曲库逻辑耦合在根组件里，任何小状态变更都会触发大范围重渲染；
   - Vite 主包 `index-*.js` 已达 **1,176 kB**（未对乐理指板、练功房、独立 TAB 窗口、名片卡做 `React.lazy` 拆包）。
5. **缺少夜间练琴深色主题**
   - `DESIGN.md §2.2` 预留的夜间练琴模式在 WPF 阶段未落地，而 React + Tailwind v4 用 CSS 变量即可零成本实现全站浅/深色切换。
6. **基础 `shadcn/ui` 原语尚不完整**
   - 目前仅接入了 12 个基础件，缺失高频桌面控件：`Slider`、`Tabs`、`Dialog`、`Tooltip`、`ScrollArea`、`Badge`、`Command`、`Sonner`。

---

## 2. 视觉定位与超越 WPF 的 5 个发力点

延续 `DESIGN.md` 的 **Modern Light Acoustic Studio** 气质（参考 **MuseScore 4 × Linear × Notion**），在 React 架构下重点拉开代差：

1. **零视觉噪音的统一组件语言**：全站清零彩色 Emoji 与原生蓝条滑块，所有交互控件 100% 走 `shadcn/ui` + `Lucide`（1.5px 线性图标）。
2. **浅色工作室 + 夜间练琴双主题**：基于 Tailwind v4 `@theme` 与 `.dark` 变量，一键切换「跟随系统 / 浅色工作室 / 夜间练琴」，谱面纸张支持独立选择「纯白印刷纸」或「暖夜护眼纸」（导出 PNG/PDF 始终保持纯白高对比）。
3. **克制的工作室微动效**：弹窗/浮层柔和淡入缩放、四模式分段滑块平滑过渡、悬浮练琴坞平滑滑出——动效控制在 `120–180ms`，绝不做花哨炫技。
4. **全局 `Ctrl+K` 命令面板**：任意页面按 `Ctrl+K`，毫秒级检索并跳转曲库歌曲、28 节乐理课、39 套指板练功、移调、选调和声、调音器或导出命令。
5. **非阻塞式 Toast 反馈（带快捷撤销）**：保存、移调、导入、批量整理、报错统一弹出右上/右下轻量 Toast；破坏性或批量修改直接附带「撤销」按钮。

---

## 3. 推荐引入的开源包清单（确认后引入）

遵循「不重复造轮子、只选成熟轻量 MIT 生态包」原则：

### 3.1 建议新增的 npm 依赖（共 4 个核心包，合计 gzip < 25 kB）

| 包名 | 协议 | 预计体积 (gzip) | 解决的问题 |
| --- | --- | --- | --- |
| **`sonner`** | MIT | ~5 kB | `shadcn/ui` 官方 Toast 通知系统，替代左下角 12px 状态栏报错，支持「撤销」动作按钮与堆叠收敛 |
| **`tw-animate-css`** | MIT | 0 kB JS（纯 CSS） | `shadcn/ui` Tailwind v4 官方动画工具，给 Dialog / Popover / DropdownMenu / Toast 提供丝滑出入动画 |
| **`cmdk`** | MIT | ~4 kB | `shadcn/ui` 官方 `Command` 命令面板底座，实现 `Ctrl+K` 全局搜曲/搜课/快捷命令 |
| **`react-resizable-panels`** | MIT | ~7 kB | 替代手写指针拖拽分隔条，提供平滑拖拽、双击复位、键盘无障碍与折叠记忆的工业级分栏（曲库栏、练功双栏、乐理三栏） |

> **可选增强包**：若需要顶栏四模式滑块 `layoutId` 弹性过渡与指板练功高光弹性反馈，可按需引入 **`motion`**（MIT，配合 `LazyMotion` 仅约 15 kB gzip）；若追求极致轻量化，纯 `tw-animate-css` + CSS Transition 也完全足够。

### 3.2 零新增依赖即可补齐的 `shadcn/ui` 原语（复用已安装的 `radix-ui`）

`package.json` 已安装统一的 `radix-ui` 包，可直接向 `src/components/ui/` 补齐以下标准组件：
- `slider.tsx` — 替换全站原生 `<input type="range">`（伴奏进度、三路独立音量、节拍器音量），锁定松林绿轨道
- `tabs.tsx` — 统一工作区二级标签与设置分页
- `dialog.tsx` — 统一所有居中模态弹窗（自带焦点陷阱、Esc 关闭、遮罩点击、无障碍 `aria-labelledby`）
- `tooltip.tsx` — 给图标按钮与快捷键提供统一悬浮提示（取代丑陋的浏览器原生 `title` 黄框）
- `scroll-area.tsx` — 统一现代极简细滚动条（彻底告别 Windows 原生粗灰滚动条）
- `badge.tsx` — 统一调号徽章（`C · 夹2品`）、和声角色胶囊（顺阶/副属/借用）、BPM 标签
- `sonner.tsx` & `command.tsx` — 封装 `sonner` 与 `cmdk` 为弦笺风格

---

## 4. 设计令牌体系（Tailwind CSS v4 单一真相源）

将 `DESIGN.md §2–§3` 完整收敛至 `src/styles/tokens.css`，**禁止在任何组件或独立 CSS 中写散落 RGB 色值**：

```css
:root {
  /* 浅色工作室（默认） */
  --canvas: #F4F4F5;        /* 底层画布 / 谱纸衬底 */
  --paper: #FFFFFF;         /* 谱面纸张 / 主卡片 / 弹窗主体 */
  --subtle: #FAFAFA;        /* 侧边栏 / 次级面板 */
  --warm-paper: #FDFBF6;    /* 乐理口诀卡 / 练耳提示卡 */
  --warm-border: #E8E2D3;

  --border: #E4E4E7;        /* 1px 轻分割线 */
  --input-border: #D4D4D8;  /* 控件默认边界 */

  --ink: #18181B;           /* 主文字 / 炭黑主按钮 */
  --body: #3F3F46;          /* 正文 / 按钮文字 */
  --muted: #71717A;         /* 副标题 / 元数据 */
  --faint: #A1A1AA;         /* 占位符 / 禁用 */

  --brand: #236B46;         /* 弦笺松林绿（唯一品牌强调色） */
  --brand-hover: #1B5437;
  --tint: #EEF6F1;          /* 选中底色 */
  --tint-border: #C5E0CF;

  --danger: #DC2626;
  --warning: #D97706;

  /* 乐理指板专色（独立于 UI 主题） */
  --fb-root: #EA580C;
  --fb-third: #7C3AED;
  --fb-fifth: #236B46;
}

.dark {
  /* 夜间练琴深色主题 */
  --canvas: #141417;
  --paper: #1D1D21;
  --subtle: #18181B;
  --warm-paper: #23211C;
  --warm-border: #38342A;

  --border: #2C2C32;
  --input-border: #3F3F46;

  --ink: #F4F4F5;
  --body: #D4D4D8;
  --muted: #A1A1AA;
  --faint: #71717A;

  --brand: #34A06B;         /* 深底保持 >= 4.5:1 WCAG AA 对比度 */
  --brand-hover: #2B8A5B;
  --tint: #162E22;
  --tint-border: #244D38;
}
```

### 排版与空间铁律
- **字号六档**：`24px`（谱名）/ `16–18px`（弹窗/工作区标题）/ `14px`（分区标题）/ `12.5px`（正文与控件）/ `11.5px`（说明与状态）/ `10.5px`（微徽章）。
- **数值等宽**：BPM、时间轴 `01:24 / 04:12`、频率 Hz、百分比缩放、品位号一律加 `tabular-nums font-mono`。
- **4px 间距网格 & 单区单主按钮**：每个工具栏或弹窗底栏最多 1 个主色按钮（炭黑或松林绿），其余一律降级为 `outline` 或 `ghost`。
- **13 寸小屏红线（1366×768 @ 125%–150% DPI）**：所有 `Dialog` 限制 `max-h-[85vh] flex flex-col`，顶栏与底栏 `shrink-0` 固定，仅中间内容区滚动。

---

## 5. 四大工作区视觉与交互优化蓝图

### 5.1 全局壳层（Header + Resizable Sidebar + Footer）
- **顶栏（48px 固定）**：
  - 左：`曲库(N)` 折叠按钮 + 浅松林绿 `+ 导入 ▾` + 撤销/重做（带 `Tooltip` 快捷键提示）；
  - 中：4 模式分段切换器（`写谱编曲 | 上琴练曲 | 每日练功 | 扒谱与指板`），选中项为白底微阴影药丸；
  - 右：`⌘K` 搜索快捷键触发按钮 + `★ 选调/和声` + 炭黑胶囊 `导出 ▾` + `调音` + `设置` + 浅/深色切换图标。
- **左侧曲库栏（`react-resizable-panels`，默认 256px，范围 200–380px）**：
  - 顶部搜索框 + 分类胶囊行（带曲数微徽章）；
  - 列表项严格两行结构：第一行「歌名 + 调号/变调夹微徽章 + 星标」，第二行「歌手 · 分类 + 更新日期」，选中态左侧 `3px` 松林绿竖条 + `--tint` 柔和底色；
  - 底部固定 4 等宽轻量操作栏，滚动区使用 `ScrollArea` 细滚动条。
- **底部状态栏（28px 极简信息条）**：仅保留左侧轻量上下文提示与右侧缩放控制（`- 100% + 适应`），重要成功/报错全部交给 `sonner` Toast。

### 5.2 写谱编曲（Compose）
- **工具栏减负**：保持清晰双层结构——上层「连点 / 改词 + 当前调常用和弦胶囊 + `+加和弦`」，下层「排版 / 和弦显示 / 谱首和弦图 / 音色 / 顺畅把位 / 编排 / 六线谱」；低频选项全部收进 `DropdownMenu`。
- **画布纯净感**：谱面纸张独立居中，带柔和纸张阴影（`shadow-[0_2px_12px_rgba(24,24,27,0.06)]`）；悬停歌词行/和弦时仅在交互层显示微弱松林绿导引，导出 PNG/PDF 零污染。

### 5.3 上琴练曲（Practice）
- **沉浸练琴空间**：进入自动收起侧栏，谱面纸张居中最大化；
- **底部悬浮深色毛玻璃练琴坞**：采用 `backdrop-blur-md bg-zinc-900/92`，内部进度条与三路独立音量全部换为定制细轨 `Radix Slider`（松林绿填充 + A–B 循环区间高亮段），视觉对齐现代专业 DAW / MuseScore 4。

### 5.4 每日练功 & 扒谱与指板（Drill & Theory）
- **仿真指板升级**：将当前 CSS Grid 格子指板进一步精修为高质感圆角指板（渐变弦粗细：6 弦最粗 → 1 弦最细、逼真品丝金属高光、3/5/7/9/12/15/17 贝壳 inlay 圆点、枫木/玫瑰木双材质）；
- **Master-Detail 分栏**：练功 39 课目录与右操作台、28 节乐理课三栏全部使用 `ScrollArea` + 清晰的卡片层级，清零所有彩色 Emoji，统一换用 `Lucide` 线性图标。

---

## 6. 分阶段优化执行路线（推荐顺序）

| 阶段 | 核心目标 | 主要动作 | 验收标准 |
| --- | --- | --- | --- |
| **Phase 1：底座与设计系统** | 引入核心 UI 包、收敛 CSS、消灭原生蓝条与 Emoji | 安装 `sonner`、`tw-animate-css`、`cmdk`、`react-resizable-panels`；补齐 `slider / tabs / dialog / tooltip / scroll-area / badge`；建立 `tokens.css`（含浅/深色主题）；接入全局 `Toaster` | 全站 0 个原生 `<input type="range">`、0 个彩色 Emoji；Toast 与浅/深色切换正常 |
| **Phase 2：组件拆分与性能拆包** | 拆解 2,555 行 `app.tsx` 与 1,339 行 `tab-editor.tsx` | 拆出 `StudioHeader`、`LibrarySidebar`、`SettingsDialog`、`PracticeDock`；对 `TheoryStudio`、`TabWorkbench`、`AiImport`、`SharePanel` 做 `React.lazy` 懒加载 | `app.tsx` 降至 500 行以内；Vite 主包从 1,176 kB 降至 < 500 kB |
| **Phase 3：四工作区与弹窗精修** | 消除 55 KB 旧手写 CSS，全面统一 `shadcn/ui` 视觉 | 迁移 `style.css` / `theory-studio.css` / `real-song-deck.css` 到 Tailwind + tokens；上线 `Ctrl+K` 命令面板；升级指板弦粗细与 inlay、深色毛玻璃练琴坞 | 四大工作区与全部弹窗视觉风格 100% 统一，无任何错位或样式打架 |
| **Phase 4：小屏与双主题实机验收** | 桌面端 13 寸高 DPI 与深/浅色闭环 | 按 `DESIGN.md §7` 反廉价感 8 条逐项核对 1366×768@125%/150% 缩放、键盘焦点与深色模式可读性；跑完 `Verify-RustMigration.ps1` | 视觉质感全面超越旧版 WPF，全量测试与构建全绿 |
