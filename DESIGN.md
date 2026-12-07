# DESIGN.md — 弦笺 (StringNote) 视觉与 UI 设计系统规范

> 本文档遵循开放的 `DESIGN.md` 语义化设计系统格式，作为 **弦笺 (StringNote)** 所有界面设计、重构与 `WPF-UI`（Fluent Design）迁移的唯一视觉真相源（Single Source of Truth）。任何面向 UI 的新增或修改都必须先对照本文档执行。

---

## 1. Visual Theme & Atmosphere（设计气质与空间氛围）

- **定位**：**Modern Light Acoustic Studio × Windows 11 Fluent**（极简浅色乐器工作室 × Win11 原生精致质感）。
- **视觉参照**：MuseScore 4、Linear、Notion、Windows 11 原生「设置」的克制排版与清晰层级。
- **核心气质关键词**：**纸面纯净、克制留白、乐器专业感、零视觉噪音**。
- **核心反模式（绝对禁止）**：
  - 禁止高饱和紫蓝渐变、赛博霓虹发光、重投影等典型“AI 模板味”；
  - 禁止露出未换皮的 Win7/Aero 灰蓝原生控件（滚动条、滑块、右键菜单、虚线焦点框）；
  - 禁止在工具栏堆砌多排等权重的带边框胶囊按钮；
  - 禁止在按钮、Tab、标题里混用系统彩色 Emoji（`🎧 🎸 ⚡ 📂 🔍` 等）与线性图标。

---

## 2. Color Palette & Semantic Roles（色板与语义令牌）

所有 UI 必须严格引用以下语义令牌（禁止在 C# / XAML 中临时发明 `#F3F5F8`、`#2F6B48`、`#DCE4DF` 等历史散落色值）。

### 2.1 浅色工作室主题（默认）

| 语义角色 | Hex | 对应 WPF / `WPF-UI` 角色 | 使用场景 |
| --- | --- | --- | --- |
| **App Canvas（底层画布）** | `#F4F4F5` | `ApplicationBackgroundBrush` | 主窗口底层工作区背景、谱纸外衬底 |
| **Elevated Surface（纸面/主卡片）** | `#FFFFFF` | `CardBackgroundFillColorDefaultBrush` | 曲谱纸面、主操作卡片、弹窗主体、输入框 |
| **Subtle Surface（次级面板）** | `#FAFAFA` | `LayerFillColorDefaultBrush` | 侧边栏、分组容器、设置卡片底色 |
| **Warm Paper（乐理暖纸）** | `#FDFBF6` | 专用语义画刷 | 乐理要点卡、听感提示卡、练耳反馈卡（边框 `#E8E2D3`） |
| **Hairline Border（轻分割线）** | `#E4E4E7` | `CardStrokeColorDefaultBrush` | 卡片描边、区域分隔线（1px） |
| **Strong Border（控件边界）** | `#D4D4D8` | `ControlStrokeColorDefaultBrush` | 输入框默认边框、按钮 Hover 边框 |
| **Primary Ink（主文字/炭黑主按钮）** | `#18181B` | `TextFillColorPrimaryBrush` | 标题、歌名、主炭黑按钮背景 |
| **Secondary Body（正文文字）** | `#3F3F46` | `TextFillColorSecondaryBrush` | 正文、表单标签、普通按钮文字 |
| **Muted Text（次要说明）** | `#71717A` | `TextFillColorTertiaryBrush` | 副标题、快捷键提示、元数据、辅助图标 |
| **Faint Text（弱占位）** | `#A1A1AA` | `TextFillColorDisabledBrush` | 占位符、禁用状态文字 |
| **Brand Accent（弦笺松林绿）** | `#236B46` | `SystemAccentColorPrimary` | **全应用唯一品牌强调色**：选中态、进度条、激活指示器、关键音高亮 |
| **Accent Hover（松林绿悬停）** | `#1B5437` | `SystemAccentColorSecondary` | 品牌按钮 Hover、高亮徽章文字 |
| **Accent Tint（浅松林绿底）** | `#EEF6F1` | `AccentFillColorTertiaryBrush` | 选中列表项、当前和弦/曲目卡片高亮底（边框 `#C5E0CF`） |
| **Danger（警示/删除）** | `#DC2626` | 语义危险色 | 删除操作、错误提示、录音停止按钮（Hover `#B91C1C`，浅底 `#FEF2F2`） |
| **Warning（注意/离调提示）** | `#D97706` | 语义警告色 | 非顺阶和弦提醒、格式兼容提示（浅底 `#FFFBEB`） |

> **`WPF-UI` 品牌色锁定**：启动时必须通过 `ApplicationAccentColorManager.Apply(Color.FromRgb(0x23, 0x6B, 0x46), ...)` 将 Fluent 强调色覆盖为弦笺松林绿，避免回退为 Windows 默认蓝色。

### 2.2 夜间练琴深色主题（Phase 3 预留）

| 语义角色 | Hex | 说明 |
| --- | --- | --- |
| App Canvas | `#18181B` | 深炭底色（避免纯黑 `#000000` 刺眼） |
| Elevated Surface | `#222226` | 卡片与面板底色 |
| Hairline Border | `#323238` | 弱边界描边 |
| Primary / Secondary Text | `#F4F4F5` / `#A1A1AA` | 高可读柔和白与锌灰 |
| Brand Accent (Dark) | `#34A06B` | 深底上保证 WCAG AA 对比度（≥ 4.5:1） |
| Score Paper（谱面纸张） | 可选纯白纸 `#FFFFFF` 或暖夜纸 `#262522` | 导出 PNG 始终保持纯白高对比印刷版 |

### 2.3 乐理与自绘专色（独立于 UI 主题）
- **CAGED 五把位色**：`C #7C9A46`、`A #D96B8A`、`G #8B74C4`、`E #4A8FD2`、`D #39A089`（仅用于指板把位框与图例，不得滥用为普通按钮底色）。
- **核心自绘画布**：`ScoreSurface`（曲谱纸面）、`TabPainter`（六线谱）、`FretboardCanvas`（枫木/玫瑰木指板）维持独立乐器/印刷美学，与外围 `WPF-UI` 壳层清晰分层。

---

## 3. Typography Rules（字体与字号层级）

- **主字体栈**：`Microsoft YaHei UI, Segoe UI Variable, Segoe UI`
- **等宽/数值字体**：`Cascadia Mono, Consolas, Microsoft YaHei UI`（用于时间轴 `01:24 / 04:12`、BPM、品位数、频率 Hz、SQLite 体积统计，防止数字跳动）。
- **严格六档字号阶梯（禁止随意发明小数碎字号）**：

| 层级 | 字号 | 字重 | 行高 | 用途 |
| --- | --- | --- | --- | --- |
| **Display / 谱面歌名** | `22–24px` | Bold | `1.25` | 主谱面标题 |
| **Page / Dialog Title** | `16–18px` | SemiBold / Bold | `1.3` | 弹窗主标题、工作台主标题 |
| **Section Title** | `14px` | SemiBold | `1.35` | 卡片分区标题、曲目名 |
| **Body / Controls** | `12.5px` | Normal / SemiBold | `1.5` | 正文、按钮、输入框、列表主项 |
| **Caption / Secondary** | `11.5px` | Normal | `1.45` | 副标题、描述说明、状态栏、表单注释 |
| **Micro Badge** | `10.5px` | SemiBold | `1.2` | 调号徽章、`A–B` 标签、快捷键提示 |

---

## 4. Component Stylings & `WPF-UI` Standards（组件与图标规范）

### 4.1 强制采用 `WPF-UI`（`Lepoco / Wpf.Ui`）控件映射

| 场景 | 统一选型 | 禁止写法 |
| --- | --- | --- |
| 主窗口与弹窗外壳 | `ui:FluentWindow` + `ui:TitleBar`（Win11 原生圆角、阴影、Snap Layouts，按需启用轻 Mica） | 禁止继续手搓 `AllowsTransparency="True"` 透明伪阴影窗口 |
| 主/次操作按钮 | `ui:Button`（`Appearance="Primary / Secondary / Transparent / Danger"`） | 禁止在每个 `.cs` 文件里复制粘贴私有的 `BuildRoundedButtonTemplate` |
| 设置项与分组 | `ui:CardControl`、`ui:CardExpander`、`ui:ToggleSwitch` | 禁止用裸 `CheckBox` + 多层嵌套 `Border` 拼设置项 |
| 数值微调（BPM / Capo / 拍号） | `ui:NumberBox` | 禁止拿普通 `TextBox` 拼接 `+` / `-` 小方块 |
| 内联提醒与全局反馈 | `ui:InfoBar`（卡片内联警告/引导）+ `ui:Snackbar`（底部浮层反馈） | 禁止只把重要错误藏在左下角 11px 状态栏 |
| 滚动条、滑块、下拉、右键菜单 | 直接继承 `WPF-UI` 全局 `ControlsDictionary` 样式 | 禁止保留未换皮的 Win7 原生控件外观 |
| 图标系统 | `ui:SymbolIcon`（Fluent System Icons 20/24 Regular）或 [`AppIcons.cs`](app/Xianpu.Desktop/AppIcons.cs)（1.5px 单色矢量 Path） | **严禁新增系统彩色 Emoji** |

### 4.2 按钮层级与视觉克制规则
1. **单区单主按钮原则**：任意工具栏、弹窗底栏或独立卡片内，最多只有 **1 个** 高强调按钮（`Primary` 炭黑或松林绿），其余动作降级为 `Secondary`（白底轻边）或 `Transparent`（无框幽灵按钮）。
2. **禁止多排边框墙**：若工具条超过 6 个操作，必须按职责分组（用细竖线 `1px #E4E4E7` 隔开），低频操作收入下拉菜单或 `CardExpander`，避免满屏带框按钮。
3. **圆角体系**：
   - 大面板 / 主卡片：`10px`
   - 按钮 / 输入框 / 下拉框：`6px`（或 `8px`，同级对齐）
   - 徽章 / 小标签：`4px`
   - 分段切换器（Segmented Control）外框 `8px`、内项 `6px`

---

## 5. Layout, Spacing & Responsive Guardrails（布局与小屏红线）

- **4px 基准间距网格**：所有 `Margin` / `Padding` 必须取自 `{ 4, 8, 12, 16, 20, 24 }`：
  - 图标与文字间距：`6px`（特例）或 `8px`
  - 同组控件间距：`8px`
  - 卡片内边距：`16px`（紧凑条 `12px 10px`）
  - 卡片与卡片间距：`12px` 或 `16px`
  - 窗口内容区外边距：`16px` 或 `20px`
- **主从列表规范（Master-Detail）**：凡管理多条记录的视图（如曲库、真歌定调台、乐理收集本、课程目录），一律采用 **左侧固定宽度（240–260px）可搜索竖向列表 + 右侧工作台**，严禁把多条曲目/记录塞成横向换行小药丸。
- **13 寸小屏红线（1366×768 @ 125%–150% DPI）**：
  - 窗口与弹窗必须按 `SystemParameters.WorkArea` 钳制最大宽高，底部操作栏固定不滚走，中间内容区包裹 `ScrollViewer`；
  - 顶栏按钮与文本在窄宽下允许紧凑折叠或 `TextTrimming="CharacterEllipsis"`，严禁出现截断不可点或横向溢出。

---

## 6. Phased `WPF-UI` Migration Roadmap（渐进迁移路线）

1. **Phase 1 — 底座与样板间（零业务风险）**
   - 引入 `WPF-UI` NuGet（MIT），在 `App.xaml` 合并 `ThemesDictionary` + `ControlsDictionary` 并锁定松林绿 Accent `#236B46`；
   - `MainWindow` 升级为 `ui:FluentWindow`（保留顶部品牌栏、谱面视口与快捷键行为不变）并接入全局 `SnackbarPresenter`；
   - 改造 `AppDialogs` 公共弹窗壳 + `SettingsDialog` 为 `CardControl / CardExpander / ToggleSwitch / SymbolIcon` 样板间。
2. **Phase 2 — 工作台逐页精修（先原型确认，再落代码）**
   - 依次统一清理 `MainWindow` 编辑工具条、`TheoryStudioView`、`EarTrainerStageView`、`ScaleDrillStageView`、`TabEditorWindow`、`TunerDialog`、`AiImportDialog` 中的硬编码色值、私有按钮模板与残留 Emoji。
3. **Phase 3 — 夜间练琴深色模式（可选）**
   - 在设置中提供「跟随系统 / 浅色工作室 / 深色练琴」切换，自绘画布同步适配护眼配色。

---

## 7. Anti-Slop Visual Critique Checklist（改 UI 必检 8 条）

每次提交任何界面改动前，必须逐条核对：
1. 是否引入了 `DESIGN.md` 之外的野生 RGB 色值或碎字号？
2. 是否混入了系统彩色 Emoji 而非 `SymbolIcon` / `AppIcons`？
3. 是否仍有原生未换皮的 Win7 滚动条、滑块、右键菜单或焦点虚线框？
4. 单张卡片/工具栏里是否超过 1 个高强调主按钮导致视觉打架？
5. 卡片与卡片、文字与边界的间距是否落在 4px 网格上且留白舒展？
6. 在 1366×768 / 125%–150% 缩放下，所有按钮与文字是否完整可见、无裁切？
7. 异步加载、空状态、错误状态（如解码失败/文件受保护）是否都在面板内有明确视觉反馈？
8. 嵌套 `Drop` / 键盘事件是否正确处理 `e.Handled` 且不阻塞 UI 线程？
