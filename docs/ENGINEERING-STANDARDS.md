# ENGINEERING-STANDARDS.md — 弦笺 (StringNote) Rust + Tauri + React 工程规范

> 本文档参考 **Microsoft Pragmatic Rust Guidelines**、**Rust API Guidelines**、**Tauri v2 官方架构与安全指南**、**Bulletproof React** 及 **React / Tailwind CSS v4 / shadcn/ui** 官方实践，并结合弦笺（StringNote）桌面/跨平台迁移现状编写。

---

## 0. 规范分级与核心原则

为避免规范流于教条或妨碍迭代，本文档采用 **RFC 2119** 风格分级：

- **必须（MUST）**：涉及数据安全、崩溃风险、跨平台边界或权限隔离的硬性约定；原则上优先由编译器、测试或 CI 强制检查。
- **建议（SHOULD）**：经过业界验证的默认最佳实践；如因业务复杂度、性能或历史兼容需要偏离，**允许在代码注释或 PR 说明理由即可**。
- **交给工具（Tooling First）**：格式、缩进、导入顺序等风格问题交由 `rustfmt`、`clippy`、`tsc` 等工具处理，不在规范文档中人为硬卡机械指标（例如不设死板的“单文件行数红线”，改按职责内聚度决定是否拆分）。

---

## 1. 系统边界与架构分层（参考 Tauri v2 安全模型）

Tauri v2 的核心架构原则是明确区分**两个信任边界**：

```text
WebView 前端（不可信 UI 投影层：React 19 + TypeScript + Tailwind v4 + shadcn/ui）
   ↓  类型安全 IPC 封装层（src/api/）
Tauri 平台壳（桥接层：app/Xianpu.Tauri/src-tauri/）
   ├── capabilities/       # 最小权限声明（按窗口 label 绑定）
   └── platform/<os>/      # 平台专属能力（如 Windows 托盘、单实例文件打开）
   ↓
Rust 共享核心（高信任领域层，平台无关）
   ├── crates/score/       # 曲谱模型、六线谱、移调、和弦推导、旧版分享解码
   ├── crates/library/     # SQLite 曲库、事务历史、快照、备份与媒体去重
   └── crates/audio/       # SoundFont 渲染、WSOLA 流式变速、混音输出
```

### 架构约束
- **【必须】共享核心与平台解耦**：`crates/score`、`crates/library`、`crates/audio` 不得依赖 `tauri` 或任何操作系统专属外壳 API（托盘、注册表、资源管理器等）。平台差异必须收敛在 `src-tauri/src/platform/<os>/`，通过条件编译 `#[cfg(target_os = "...")]` 隔离。
- **【必须】前端输入按不可信数据处理**：Rust 侧 `#[tauri::command]` 必须自行校验路径合法性、文件体积上限、字段边界与版本号（`revision`），不假设前端校验一定生效。
- **【必须】最小权限 Capabilities & CSP**：`src-tauri/capabilities/` 仅授予窗口实际用到的权限；`tauri.conf.json` 保持严格 CSP，不引入未审计的远程脚本。
- **【建议】单一真相源**：曲谱内容、曲库状态、伴奏进度以 Rust / SQLite 为准；前端通过 IPC 修改后接收返回快照或订阅 Rust 事件（`emit`）同步，避免在前端长期维护与后端脱节的双份持久化状态。

---

## 2. Rust 开发规范（参考 Microsoft Pragmatic Rust Guidelines & Rust API Guidelines）

### 2.1 错误处理与稳定性
- **【必须】生产路径避免非预期 `panic`**：`crates/*` 与 `src-tauri/src/` 非测试代码中，可恢复错误统一返回 `Result<T, E>` 并用 `?` 向上传播，避免对外部输入、文件 I/O、数据库查询使用 `.unwrap()`。
  - *例外*：测试代码（`#[cfg(test)]`）、进程启动前不可恢复的编译期常量或已通过前置条件数学保证成立的不变量（建议用 `.expect("说明为何此处不可能失败")` 写明前提）。
- **【建议】库错误结构化，边界错误面向用户**：`crates/*` 内部保持清晰的错误语义；在 `#[tauri::command]` 边界映射为简明、可操作的中文提示返回给前端，避免直接把底层原始错误码抛给用户。

### 2.2 SQLite、文件系统与数据安全
- **【必须】持久化写操作原子化**：
  - 曲库写操作（编辑、撤销、重做、分类更新）使用 SQLite 事务并校验 `revision` 乐观锁，防止多窗口或并发请求静默覆盖较新版本。
  - 配置文件、快照、音色槽等关键文件写入采用「临时文件 → 写入并 `sync_all()` → 原子 `rename`」模式，降低异常退出导致文件损坏的风险。
- **【必须】外部文件与路径设防**：
  - 打开用户选择的外部 SQLite（旧版备份、历史快照）时启用 `PRAGMA trusted_schema = OFF` 并校验完整性，且始终在临时副本上只读解析，**绝不修改用户原始外部文件**。
  - 涉及目录复制、清理或按相对路径读取媒体时，必须用 `canonicalize()` 校验目标位于允许根目录内，并用 `symlink_metadata()` 防止符号链接越界；读取外部流时使用 `take(MAX_BYTES + 1)` 限制内存峰值。

### 2.3 并发与音频实时性
- **【必须】按锁生命周期选对原语**：
  - 短耗时同步临界区使用 `std::sync::Mutex`，并在同步块内尽快释放，**不得跨 `.await` 持有 `std::sync::MutexGuard`**。
  - 如确需跨 `.await` 持锁，改用异步锁（如 `tokio::sync::Mutex`）或重构为先提取数据、释放锁后再 `await`。
- **【建议】音频回调线程轻量化**：`crates/audio` 的实时拉流/混音回调内避免文件 I/O、数据库查询与大块堆分配，将解码和 WSOLA 变速放在后台工作线程并通过有界环形队列（`rtrb`）衔接。

### 2.4 模块划分与验证
- **【建议】按领域职责拆分模块**：当一个文件同时承担解析、状态变更与序列化等多项职责且阅读成本上升时，拆分为子模块（例如 `tab/ascii.rs`、`tab/expression.rs`、`tab/playback.rs`）。
- **【必须】核心逻辑带隔离测试**：新增曲谱规则、数据迁移、备份恢复或音频处理逻辑时，在对应 crate 下补充基于 `tempfile::tempdir()` 的自动化测试，严禁在测试中触碰真实用户曲库。

---

## 3. React + TypeScript + Tailwind v4 / shadcn/ui 规范（参考 Bulletproof React & React 官方文档）

### 3.1 目录组织与模块边界（Feature-Driven）
参考 **Bulletproof React**，建议逐步从“按文件类型平铺”演进为“**按功能域（Feature）内聚**”：

```text
app/Xianpu.Tauri/src/
├── components/ui/      # 纯 shadcn/ui 基础原语（保持干净，不掺业务逻辑）
├── api/                # 统一封装 Tauri invoke() 与事件监听（强类型边界）
├── features/           # 按工作区/业务域组织（compose / practice / drill / theory / library / settings）
│   └── <feature>/
│       ├── components/ # 域内 UI 组件
│       ├── hooks/      # 域内自定义 Hook
│       ├── model/      # 域内纯逻辑与类型（便于脱离 DOM 单测）
│       └── index.ts    # 仅导出对外公开 API，避免跨模块深层引用内部文件
├── stores/             # 跨工作区共享客户端状态（Zustand）
└── styles/             # Tailwind v4 @theme 令牌与极简基础样式
```

- **【建议】单向引用**：通用 `components/ui`、`lib`、`api` 不反向依赖 `features/`；不同 feature 之间优先通过公开入口或顶层编排通信，减少循环依赖。
- **【建议】渐进拆解巨石组件**：对于当前已较庞大的组件（如 `app.tsx`、`tab-editor.tsx`），遵循**童子军原则**——修改或新增子功能时，顺手把独立弹窗、侧栏或工具条抽成独立组件/Hook，不必为拆分而停工重写。

### 3.2 React 状态与 Effect 规范（参考 React 官方文档 *You Might Not Need an Effect*）
- **【建议】优先推导而非同步 State**：能从现有 `props` 或 `state` 直接算出的值（如筛选后的曲库、谱面布局、和声分析结果），在渲染期直接计算或用 `useMemo` 缓存，不要用 `useEffect` + 额外 `setState` 做二次同步。
- **【必须】`useEffect` 做好清理与竞态防护**：仅在同步外部系统（Tauri 事件监听、WebAudio、定时器、全局快捷键、异步 IPC）时使用 `useEffect`；必须返回清理函数，并在异步回调中用 `cancelled` 标志防止快速切换时旧请求覆盖新状态。
- **【建议】状态分层管理**：
  - **高频状态独立订阅**：播放时间轴、游标、调音器指针等高频刷新数据放入独立 Zustand store（如 `usePlaybackClock`），由叶子组件局部订阅，避免触发整棵组件树重渲染。
  - **局部状态就近存放**：表单草稿、下拉开关、临时筛选等仅限单组件使用的状态留在组件内 `useState`，不过度全局化。

### 3.3 TypeScript 与 IPC 封装
- 当前曲谱编辑由 [React 适配层](../app/Xianpu.Tauri/src/hooks/use-score-mutations.ts)接收交互，[编辑服务](../app/Xianpu.Tauri/src/services/score-edits.ts)处理排队、版本检查与回包。服务通过注入的函数访问 IPC，保持可在无 WebView 环境下测试。组件通过 `useSession` 读取当前曲谱，禁止将异步任务开始时的旧整谱重新写回。
- 新增曲谱编辑命令时在[共享类型](../app/Xianpu.Tauri/src/api/score-types.ts)声明入参，经[命令适配器](../app/Xianpu.Tauri/src/api/score-commands.ts)发送。修改非当前曲目需显式携带目标 ID 和修订号，不能隐式激活该曲。
- **【必须】保持严格类型检查**：维持 `tsconfig.json` 的 `strict: true`，避免无原因使用 `any`；扩展 shadcn/原生控件 props 时优先使用 `React.ComponentProps<typeof Button>`。
- **【建议】收敛 IPC 调用层**：新功能尽量将 `invoke("...")` 封装到 `src/api/` 下的强类型函数中，而不是在组件 JSX 中散写裸命令字符串，方便重构命令名、统一错误处理及编写单元测试。

### 3.4 Tailwind CSS v4 与 `shadcn/ui` 样式规范
- **【必须】遵循 Tailwind v4 层级机制**：自定义基础样式放入 `@layer base`，避免未分层（unlayered）全局标签选择器（如裸 `main { ... }`）意外覆盖 Tailwind 工具类。
- **【建议】语义令牌优先**：颜色、背景、边框统一引用 `@theme` 语义类（`bg-card`、`bg-secondary`、`text-muted-foreground`、`border-border`、`text-primary`），同时兼容浅色工作室与夜间深色主题，减少硬编码 `bg-white` / 散落 RGB。
- **【建议】组合优于魔改**：保持 `src/components/ui/` 原语通用干净；弦笺特有的业务变体在业务组件中通过组合封装，方便后续平滑升级 `shadcn/ui`。
- **【建议】交互组件一致性**：优先使用统一的 `shadcn/ui` 原语（`Slider`、`Dialog`、`DropdownMenu`、`Tooltip`、`Command`）、`sonner` Toast、`@tauri-apps/plugin-dialog` 与 `lucide-react` 图标；避免混用 `window.confirm`、未换皮原生控件或彩色 Emoji。
- **【建议】按需懒加载重型模块**：乐理指板、Guitar Pro 解析、名片卡等非首屏必需模块适合使用 `React.lazy` / 动态 `import()` 拆包，控制首屏加载体积。

### 3.5 谱面布局与乐手交互准则
- **谱面优先**：保留可读字号及谱面比例；写谱的低频工具按任务收起，练琴时不要用浮层挡住正在演奏的小节。预览、打印和实时编辑分别检查。
- **语义与状态一致**：同一动作的用词、图标、禁用状态和选中状态保持一致；不靠颜色单独传达状态。
- **窄屏按可用窗口适配**：Android 触控与窗口差异放在 `src/platform/android-layout.css` 或平台入口，不意外改变桌面布局与键盘交互；支持横竖屏与分屏，给底栏、软键盘和系统安全区留空间。触屏路径不得依赖右键、悬停或 Shift。
- **指板比例不失真**：CAGED 和 3NPS 的形状、品位与音点不得独立拉伸；选把位聚焦到对应范围，全指板视图按可用空间等比缩放，不引入整页横滚，也不挤出课程正文。
- **弹窗与反馈**：长表单只滚动内容区，让标题、关闭和主按钮始终可达；验证焦点返回、Esc / Android 系统返回键及二级弹窗。空态、加载和错误分别提示；取消文件选择不要当作导入失败。
- **界面验收基线**：覆盖 Windows 窄窗口及 125% / 150% DPI 缩放、Android 手机横竖屏与平板宽屏，同时核对浅色与深色主题。

---

## 4. 依赖引入与合入前验证

### 4.1 第三方依赖选型原则
- **务实复用**：面对复杂底层能力（如音频解码/变速、二维码编解码、无障碍弹窗/命令面板/Toast），优先评估协议友好（MIT / Apache-2.0 / BSD）、维护活跃、体积可控的成熟包，避免手写脆弱的替代品。
- **透明引入**：新增核心依赖前，在提交说明或沟通中写明「包名、协议、解决的问题、引入原因」。

### 4.2 变更验证门禁
功能改动按 [AGENTS.md](../AGENTS.md) 的影响范围运行对应门禁（跨端/全量改动可运行 [Verify-RustMigration.ps1](../scripts/Verify-RustMigration.ps1)）：

```powershell
# 前端单元测试 + TypeScript 类型检查 + Vite 构建
Set-Location app/Xianpu.Tauri
npm.cmd test
npm.cmd run build

# 从仓库根目录运行 Rust 全工作区测试和静态检查
Set-Location ../..
cargo test --locked --workspace
cargo clippy --locked --workspace --all-targets -- -D warnings
```

纯文档改动核对内部链接、入口名称和公开版本；涉及官网运行发布静态检查。具体体验项目见[跨端功能验收](FUNCTIONAL-ACCEPTANCE.md)，按变化选择对应平台，不把浏览器模拟当成真机。

### 4.3 Code Review 重点关注项

- **【必须】Core 契约变更**：按[核心设计指南](CORE-DESIGN.md#7-核心改动-pr-的文档与验证清单)核对行为、受影响平台、回归与文档同步；纯内部重构可写明无外部影响，不新增静态门禁。
Review 不纠结个人代码偏好，优先看以下 6 类高价值问题：
1. **数据安全**：是否会损坏/覆盖用户曲库或外部原文件？有无路径穿越、未限流读取或非原子落盘？
2. **并发与竞态**：Rust 是否跨 `.await` 持锁？React 异步切换歌曲/弹窗时是否有过期响应覆盖？
3. **跨平台边界**：平台专属代码是否错误渗入了 `crates/*` 共享核心？
4. **可维护性**：是否把不相关的逻辑继续塞进了巨石组件，还是做到了合理的职责内聚？
5. **体验一致性**：浅/深双主题、13 寸高 DPI 缩放、键盘快捷键（输入框内不误触发）、错误反馈是否清晰自然？
6. **回归保障**：核心规则或已修 Bug 是否有对应自动化测试兜底？

### 4.4 分支模型与合入顺序

- **`release` 常驻开发集成，`main` 承载正式发版基线**：
  - 常规小改动、小修复直接在 `release` 分支提交推进（`ci.yml` 自动运行静态检查、前端测试构建、Rust Clippy 与单测，连续推送自动取消同分支过期任务）。
  - 较大功能或跨端重构从 `release` 切出短期特性分支（`feat/*`、`fix/*`），完成后向 `release` 提 PR，触发全平台相关检查通过后合回 `release`。
  - `main` 同步关联公开官网（GitHub Pages）与正式发版溯源，禁止直接 push；准备发版时在 `release` 同步版本号，由 `release` 向 `main` 提发版 PR，检查全绿合并后再从 `main` 对应提交打标签发布，发版后保持 `release` 与 `main` 对齐。
- **开工前先确认当前工作线状态**：查看当前分支、未提交改动、远端 `release` / `main` 和打开的 PR；若上一项还有未收口改动，先完成合流，不从过期基线暗自分叉，也不擅自覆盖他人工作区。
- **不在 `docs/` 堆一次性过程文件**：单次审查发现、单版本 QA 流水账和单 PR 回归记录直接写进 PR 描述或 GitHub Release 说明；长期有效的契约或回归门槛收进 [CORE-DESIGN.md](CORE-DESIGN.md) 或 [FUNCTIONAL-ACCEPTANCE.md](FUNCTIONAL-ACCEPTANCE.md)。

### 4.5 发布同步与构建性能

- **【必须】区分标签、草稿和公开发布。** 源码标签、CI 产物、发布草稿都不等于可下载。GitHub Release 是正式资产的唯一来源；Windows、Android 和 macOS Beta 的安装包必须可追溯到已验证的同一源码树。
- **【必须】发布验收包含官网和更新通道。** 按 [发布手册](RELEASING.md) 校验公开 Release、官网首页与下载页、Windows 稳定更新清单；任一不同步则记录为「已公开，渠道同步中」，不能报「发布全部完成」。不得提前挂草稿地址。
- **【必须】镜像复用正式原件。** 不为国内镜像重打包、重签或替换 Windows 自动更新清单。对镜像做不登录的完整下载及 SHA-256 比对，再展示入口；镜像延迟不阻塞 GitHub。
- **【建议】缩短等待不降低验证质量。** 取消同一 PR 已被新提交替代的任务，利用可信主线缓存，复用相同源码树的产物证据。合并重复检查前先核对分支保护与覆盖范围，不按文件路径粗暴跳过必需检查，不取消正式标签构建。
