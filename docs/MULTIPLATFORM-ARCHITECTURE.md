# 弦笺 (StringNote) Rust + Tauri v2 多端架构开发规范与实践评估

> 本文结合 **Tauri v2 官方项目结构与安全模型**、**Cargo 平台依赖规则**、**Rust Hexagonal（六边形/端口适配器）Workspace 实践**、**Material 3 Window Size Classes** 及 **Android 16 KB 页大小与后台服务官方指南**编写，补充 [`ENGINEERING-STANDARDS.md`](ENGINEERING-STANDARDS.md)，明确「核心层 vs 适配层怎么划分」「不同设备怎么适配」，并对弦笺当前 Windows + Android 双端实现做一次架构体检。

---

## 一、核心分层模型：哪些是核心，哪些是适配层

跨桌面（Windows / macOS / Linux）与移动（Android / iOS）的 Rust + Tauri 应用，应遵循**自外向内单向依赖**的四层模型：

```text
┌─────────────────────────────────────────────────────────────────────────┐
│ Layer 4 · 原生系统胶水层（极薄，只做 Rust 无法直接调用的 OS SDK 能力）      │
│   Android: gen/android/ (Kotlin Activity / ForegroundService / Plugin)  │
│   Apple:   gen/apple/   (Swift AVAudioSession / ShareSheet / Plugin)    │
│   Windows: src-tauri/src/platform/windows/ (托盘 / 文件关联 / 资源管理器)  │
├─────────────────────────────────────────────────────────────────────────┤
│ Layer 3 · Tauri 平台桥接与权限层（app/Xianpu.Tauri/src-tauri/）           │
│   ├── capabilities/         按窗口与平台声明最小权限（main + windows 等）   │
│   ├── tauri.<os>.conf.json  按平台覆盖打包、签名、更新与最小系统版本配置     │
│   ├── src/platform/         统一门面（mod.rs）+ 各 OS 实现 + 非目标端降级   │
│   └── src/*.rs              IPC Command、应用状态管理、输入安全校验         │
├─────────────────────────────────────────────────────────────────────────┤
│ Layer 2 · React 跨端 UI 投影层（app/Xianpu.Tauri/src/）                   │
│   ├── 共享业务界面与纯计算   谱面渲染、指板 SVG、乐理、练功（核心界面复用） │
│   └── src/platform/         能力探测、窗口断点、触控外壳、IPC/弹窗差异抹平   │
├─────────────────────────────────────────────────────────────────────────┤
│ Layer 1 · Rust 共享核心层（crates/* — 领域与引擎核心）                    │
│   ├── crates/score/         曲谱模型、乐理、六线谱、移调、导入导出编解码     │
│   ├── crates/library/       SQLite 曲库、事务历史、快照、媒体去重、旧库解析  │
│   └── crates/audio/         SoundFont 渲染、WSOLA 变速、混音与共享时钟      │
└─────────────────────────────────────────────────────────────────────────┘
```

*(注：`tauri ios init` 生成的原生工程目录为 `src-tauri/gen/apple/`，并非 `gen/ios/`。)*

### 职责划分红线表

| 归属层级 | 应该放什么 | **绝对不能放什么** |
| --- | --- | --- |
| **共享核心层 (`crates/*`)** | 领域模型、算法、SQLite 读写事务、音频合成与混音、序列化/压缩、文件格式解析与校验 | `tauri` 依赖、托盘/窗口/Intent/URI 概念、硬编码系统路径、OS 级 `#[cfg(target_os = "...")]` 业务分支 |
| **应用编排层 (`src-tauri/src/*.rs`)** | `#[tauri::command]` 入口、参数与体积校验、乐观锁 `revision` 检查、组合 `crates/*` 与 `platform::*` | 大段纯乐理/文件解析逻辑、直接内联平台原生 API 调用、大量散落的 `#[cfg(target_os = "...")]` |
| **平台适配层 (`src-tauri/src/platform/`)** | 对外暴露统一的跨平台门面函数/命令；内部按 `<os>/` 分目录实现，非目标端返回优雅降级或明确错误 | 业务逻辑、数据库 SQL、UI 布局决策 |
| **原生胶水层 (Kotlin / Swift)** | 系统强制走原生 SDK 的能力：前台媒体服务、音频焦点、运行时权限、系统分享面板、`content://` 内容流读取、剪贴板焦点检查 | 曲谱解析、业务规则、状态持久化（除非极轻量的系统会话态） |
| **前端适配层 (`src/platform/`)** | 平台能力 Context、窗口尺寸分级（compact/medium/expanded/short）、触控与桌面外壳切换、抹平跨端 IPC/Dialog 行为差异 | 直接在业务组件里散落写 `navigator.userAgent` 判断 |

---

## 二、Rust 代码怎么组织与隔离平台差异

### 1. 用 Cargo Crate 物理隔离核心层
在 Rust 中，**编译器是最好的架构守门员**。把领域核心拆成独立 workspace crate（`crates/score`、`crates/library`、`crates/audio`），且不引入 `tauri`，即可从编译期杜绝窗口壳、插件或平台 UI 代码反向污染核心。

*(注意：不依赖 `tauri` 不等于完全没有系统交互。例如 `crates/audio` 虽无 `target_os` 条件编译，但通过 `rodio` 打开各平台底层音频输出设备——Windows WASAPI、Android Oboe、Apple CoreAudio——因此音频延迟、重采样与设备切换行为仍需按平台实测。)*

### 2. 条件编译 `#[cfg]` 与 Trait 抽象的选择原则
- **【必须】核心层避免 `target_os` 条件编译**：`crates/*` 的非测试代码原则上不出现 `#[cfg(target_os = "...")]`。底层驱动差异优先交给成熟跨平台 crate，或由上层通过参数/Trait 注入。
- **【必须】区分 Rust 源码与 `Cargo.toml` 的 `cfg` 能力边界**：
  - **在 Rust 源码（`.rs`）中**：`tauri-build` 会在编译期注入 `desktop` / `mobile` 自定义 `cfg`，因此区分“桌面自由目录 / 多窗口 / 托盘”与“移动应用沙盒 / 单 Activity”时，**优先使用 `#[cfg(desktop)]` / `#[cfg(mobile)]`**（或 `#[cfg(any(target_os = "android", target_os = "ios"))]`），不要写 `#[cfg(not(target_os = "android"))]`（否则未来加 iOS 时会被误归入桌面分支）。
  - **在 `Cargo.toml` 中**：Cargo 自身的 `[target.'cfg(...)'.dependencies]` **不识别**构建脚本注入的 `desktop` / `mobile`！依赖声明必须使用 Cargo 原生支持的条件表达式，例如：
    - 仅桌面端：`[target.'cfg(not(any(target_os = "android", target_os = "ios")))'.dependencies]`
    - 仅单一系统：`[target.'cfg(target_os = "windows")'.dependencies]`、`[target.'cfg(target_os = "android")'.dependencies]`
- **【建议】`#[cfg]` 收敛在 `platform/` 目录内**：
  - 在 `src-tauri/src/platform/` 下按能力提供门面（如 `tray.rs`、`file_open.rs`、`audio_session.rs`），具体实现放在 `platform/windows/`、`platform/android/` 及未来的 `platform/macos/`、`platform/ios/`。
  - 当支持的平台扩展到第 3 个及以上、或同一能力在多处被调用时，再按实际复用需求抽取统一门面或内部 `trait`，避免为尚未开工的平台做过度抽象。
- **【必须】命令签名跨平台一致**：前端可能调用的平台命令，在非目标平台上应保留桩实现并返回 `Ok(默认无操作)` 或明确、可预期的中文 `Err(...)`，避免前端 `invoke` 报未注册命令异常或触发 `panic`。

### 3. Tauri v2 配置与权限分层
- **配置叠加**：共享配置放在 `tauri.conf.json`，平台覆盖配置独立拆成 `tauri.android.conf.json`、`tauri.ios.conf.json`（如关闭移动端的桌面自动更新器、设置 `minSdkVersion` / `versionCode`）。
- **权限按平台收敛**：`capabilities/main.json` 只放全端共需的最小权限；桌面专属权限（如 `updater:default`、`process:allow-restart`）独立放进 `capabilities/windows.json` 并加 `"platforms": ["windows"]`。

---

## 三、不同设备形态怎么适配（桌面 / 平板 / 手机）

### 1. 原则：按「能力 + 窗口空间 + 输入方式」适配，而不是按 OS 名称写死
同一台 Android/iPad 设备既可能是窄屏竖屏，也可能是宽屏横屏或分屏；同一台桌面电脑也可能被拖成窄窗口。运行时上下文应尽量拆成三个正交维度：

1. **窗口空间分级（Viewport Class，参考 Material 3）**：
   - `compact`（窄屏手机竖屏）：`width < 600px`
   - `medium`（折叠屏展开 / 小平板竖屏）：`600px <= width < 840px`
   - `expanded`（平板横屏 / 桌面宽屏）：`width >= 840px`
   - `short`（手机横屏矮窗口）：`height < 480px`（独立识别，避免顶栏+底栏吃光谱面垂直空间）
2. **输入方式（Pointer / Hover）**：
   - 桌面键鼠（`hover: hover` + `pointer: fine`）：支持右键上下文菜单、悬停提示、键盘快捷键（`Ctrl/Cmd`、`Alt+点击`、方向键走位）。
   - 触控屏（`pointer: coarse`）：不把核心操作藏在 `:hover` 或右键里；统一映射为明确可见按钮、长按或底部动作抽屉，触控热区建议 `>= 44×44px`。
3. **平台能力开关（Feature Capabilities）**：
   - 由 Rust `platform_capabilities()` 下发语义化布尔能力，而不是让前端靠 `userAgent` 猜完整特性集合。

### 2. 移动端 WebView 与系统集成必避的 5 个工程坑

1. **安全区与动态视口**：HTML 配 `viewport-fit=cover`，布局用 `100dvh` 替代 `100vh`，顶/底/侧边距使用 `env(safe-area-inset-*)`，兼容 Android 15+ 强制 `enableEdgeToEdge()` 与 iOS 刘海/指示条。
2. **文件选择与内容流**：移动端没有任意文件系统路径，系统选择器返回 `content://`（Android）或安全作用域 URL（iOS）。**禁止把 `content://` 当路径拼字符串**，必须流式读取、校验大小上限（如 64 MiB）后拷入应用私有缓存再交给 Rust 处理；另需抹平平台差异（例如 Tauri Android 取消保存弹窗抛异常，前端适配层应统一转成桌面的 `null`）。
3. **大体积二进制 IPC 转换**：Android WebView 跨 `postMessage` 直接传递大字节数组或一次性调用 `String.fromCharCode(...bytes)` 容易导致调用栈溢出或生成庞大 JSON 数字数组。当前 `binary-ipc.ts` 采用**在 JS 侧按 12 KiB 分批转 Base64，最后拼成单条 IPC 消息（`{ binaryBase64 }`）**发送——它规避了大数组转换开销与栈溢出，但**不是流式分块传输，也未突破单条 IPC 消息的体积上限**；超大文件仍应走原生文件/缓存路径。
4. **后台音频策略与生命周期**：
   - **默认离开前台暂停**：应用退到后台或锁屏时，默认暂停播放并释放音频焦点，避免在后台无预期出声。
   - **后台续播属于显式例外**：仅当用户主动开启「后台续播」时，才启动 Android `mediaPlayback` 前台服务与 `MediaSession` 媒体通知保活（`MediaStyle` 媒体通知在 Android 13+ 属于官方豁免范围，无需为它额外申请 `POST_NOTIFICATIONS`）。
   - **系统中断独立处理**：来电、其他应用抢占音频焦点或拔出耳机（`ACTION_AUDIO_BECOMING_NOISY`）时，无论是否开启后台续播，均应立即按中断暂停播放并同步通知前端。
   - **Android 8+ 前台服务启动时序**：一旦调过 `startForegroundService()`，在 `onStartCommand()` 完成 `startForeground()` 登记前**严禁提前调 `stopService()`**，必须先标记取消，待 `onStartCommand()` 登记占位通知后再 `stopForeground(STOP_FOREGROUND_REMOVE)` + `stopSelfResult(startId)`，避免 `ForegroundServiceDidNotStartInTimeException`。
   - **息屏 JS 定时器冻结**：锁屏后 WebView 的 JS 定时器会被系统挂起，后台播放结束检测与前台服务收尾必须由 Rust 原生线程或原生 Service 负责。
5. **源码/CI 检查与最终签名 APK 发版验收必须分层**（不可混为一谈）：
   - **原生库编译检查（如 `android-core.yml`）**：目前为手动触发（`workflow_dispatch`），仅编译 ARM64 Rust `.so` 库并用 `llvm-readelf` 核验 ELF `0x4000` 加载段对齐，**不编译 Kotlin、也不检验最终 APK**。
   - **R8 Release 混淆规则**：除项目自定义的 `proguard-rules.pro`（保留 `PracticePlugin` 及 `*Args` 类）外，必须确认 Tauri 生成的 **`proguard-tauri.pro`** 实际参与了 Release 构建（2.0.0 打包期间曾因漏掉 `proguard-tauri.pro` 导致启动崩溃）。
   - **最终签名 Release APK 必验项**：发布前必须在真机/正式签名包上单独核验——① 用 `zipalign -c -P 16 4` 校验 APK 内未压缩 `.so` 的 **ZIP 16 KiB 对齐**；② 用 `apksigner verify --print-certs` 核对 **正式签名与证书指纹**；③ **Release 模式冷启动**（不能用 Debug APK 代替）；④ **同包名、同正式签名且更高构建号（`versionCode`）的覆盖升级**；⑤ **后台续播与「播放后立刻暂停 / 按 Home / 拔耳机」时序**。

---

## 四、弦笺（StringNote）当前多端状态与实践评估

### 1. 各端当前证据边界状态

| 目标平台 | 当前状态 | 证据边界说明 |
| --- | --- | --- |
| **Windows (x64)** | **已实现 / 已编译 / 已真机验证** | 主力开发与发布平台；CI 自动覆盖前端构建测试 + Rust Clippy/单测，`release.yml` 自动生成 NSIS 安装包、Ed25519 更新清单与便携包。 |
| **Android (ARM64 手机与平板)** | **2.0.0 已真机验证；工作区增量修复待真机复验** | 2.0.0 正式签名 APK 已在 OPPO 真机通过 Release 冷启动与同签名覆盖升级验证；当前工作区新增的后台服务快速启停与音频焦点主线程序列化修复已完成 Kotlin 离线编译，但尚未打新 APK 在真机复验。后续每次发正式签名 APK 均须按上述必验清单逐项核验。 |
| **macOS** | **规划中** | 尚未开工；待立项时再按需适配菜单栏、快捷键（`Cmd`）、CoreAudio 与 `.dmg` 签名打包。 |
| **iOS / iPadOS** | **规划中** | 尚未开工；待立项时再初始化 `gen/apple/` 并适配 `AVAudioSession`、触控与 Safari/WKWebView 特性。 |

### 2. 当前实践亮点（值得继续保持）
- **核心 crate 与 Tauri 壳边界清晰**：实测 `crates/score`、`crates/library`、`crates/audio` 非测试代码中未引入 `tauri`、也未出现 `#[cfg(target_os = ...)]`，领域模型、SQLite 事务与音频合成核心在 Windows 与 Android 间直接共享。
- **权限与平台依赖隔离规范**：`capabilities/main.json` 与 `capabilities/windows.json` 按平台拆权；`src-tauri/Cargo.toml` 使用 Cargo 原生 `target_os` 条件仅在 Windows 引入 `tray-icon`、`tauri-plugin-updater`、`tauri-plugin-process`，`tauri.android.conf.json` 关闭移动端更新器。
- **移动端 WebView 关键差异已做封装**：`android-layout.ts` 按 Material 3 断点（`600px / 840px` + `short 480px`）响应窗口空间；`binary-ipc.ts` 规避 JS 大数组转换问题；`file-dialog.ts` 统一取消保存弹窗语义。
- **后台音频安全与生命周期设计严谨**：Android 剪贴板仅在 `hasWindowFocus()` 下读纯文本不解引用 URI；导入练琴包严格限制 `content://` + 64 MiB 上限 + 36 字符 UUID 防路径穿越；Rust `BackgroundWatch` 线程避免锁屏冻定时器；前台服务启动中取消已做防 `ForegroundServiceDidNotStartInTimeException` 保护。

### 3. 留待未来扩端时再收敛的 4 处结构性小债（**当前 2.0.0 不必大重构**）

| # | 当前现状（实测位置） | 说明与后续演进时机 |
| --- | --- | --- |
| 1 | **`PlatformCapabilities` 与命令名按 OS 二元对立**<br>`src-tauri/src/platform/mod.rs`（`windows_shell` / `android_practice`、`android_*` 命令） | 仅维护 Windows + Android 时直观够用；**待开工 macOS 或 iPadOS 时**，再按实际复用面拆为语义化能力字段与跨移动平台命令名。 |
| 2 | **`backing.rs` 包含多处 `#[cfg(target_os = "android")]`**<br>`src-tauri/src/backing.rs` | 播放控制层直接调用了 Android 音频会话逻辑；待接入第二个移动平台（iOS `AVAudioSession`）时，再抽到 `platform/audio_session.rs`。 |
| 3 | **`library_location.rs` 使用 `#[cfg(not(target_os = "android"))]`**<br>`src-tauri/src/library_location.rs:72,83` | 未来加入 iOS 时需改为 `#[cfg(desktop)]` / `#[cfg(mobile)]`，避免 iOS 误走桌面目录锁与自定义目录路由。 |
| 4 | **前端 `src/platform/android-*` 布局受 `androidPractice` 控制**<br>`src/platform/android-layout.ts`、`android-layout.css`、`android-disclosure.tsx` | 当前明确只服务 Android 窗口适配；未来开工 iPadOS/iOS 时需结合实际设备断点与 WKWebView 行为逐项验证后再抽成共享响应层，不能假设改名即用。 |

---

## 五、落地原则总结

1. **当前阶段（2.0.0 双端发版）**：现有架构合理且稳健，**不为了“理论完美”提前大重构**。
2. **后续扩展（macOS / iPadOS / 新能力）**：等具体目标端正式开工时，再以真实需求为驱动抽取它确实要复用的平台接口，并严格遵守“源码检查 → CI → 签名 Release 包真机验收”的分层验证边界。
