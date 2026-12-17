# 弦笺 2.x 发布手册

本页区分测试构建、正式签名安装包和 GitHub 正式发布。Windows 与 Android 安装包出自同一个已合并、已验证的源码版本。

## 一、合并前

1. 日常功能与修复先在常驻 `release` 分支集成（小改动直接推 `release`，大功能从 `release` 切特性分支做完合回 `release`）。准备发版时，在 `release` 同步 `app/Xianpu.Tauri/src-tauri/Cargo.toml`、`tauri.conf.json` 和根目录 `Cargo.lock` 中的应用版本，再从 `release` 向 `main` 提发版 PR。Android 覆盖升级要求签名一致，且发布用 `bundle.android.versionCode` 单调递增；若曾发过同版本候选包，检查正式包的构建号不比候选包低。
2. 发版 PR 执行前端测试与生产构建、Rust 测试与 Clippy，并按变更范围运行 [Android ARM64 verification](../.github/workflows/android-core.yml) 与 [macOS ARM64 smoke](../.github/workflows/macos-ci.yml)。在发版 PR 描述或 Release 说明中分别记录源码、CI、实际产包和真机验收结果（不在 `docs/` 新增单版本 QA `.md` 文件）。
3. `release -> main` PR 合并后，确认发布标签指向 `main` 上的最终合并提交且与待发安装包一致，并将 `release` 与 `main` 同步对齐，避免快捷推送所有本地标签。正式发行的标签和资产不要事后替换；若未公开草稿需要重打标签，先确认旧草稿、旧流水线与旧资产不会混入。

### 变更范围与版本编号

- 纯文档、官网和更新清单：只跑静态链接、版本、渠道和清单校验。Windows 必须检查的状态仍会出现，但不消耗 Windows 编译资源。
- 明确属于单端的平台适配：只跑对应平台的构建和测试，多个端取并集。Core、共用前端、共用依赖、无法识别的路径或无法比对的提交，按三端处理。正式发布仍依据拟发布平台的完整签名和真实产物验收，不把 PR 的快速检查当发布验收。
- Core 或依赖方的共享契约有变更时，PR 同时记录影响范围、实际验证与[设计文档同步](CORE-DESIGN.md#7-核心改动-pr-的文档与验证清单)；不影响契约则说明原因。此项不改变既有 CI 分流或自动发布规则。
- 公开版本统一采用三段号。若只修 Android，可发 `android-v2.0.4`，Windows 与 Mac 继续 2.0.3；只修 Mac 的 Beta 可发 `macos-v2.0.4`。三端同发使用 `v2.0.4`（如任一平台已公开同版本补丁，则不发送另一份冲突的同平台同版本安装包，选择新三端版本）。官网在分端版本不同时逐端显示版本，不宣称统一升级。
- Android 内部 `versionCode` 必须递增。未公开候选包重打可沿用对外版本并增加构建号；已公开包的修复升对应平台补丁版本，不能换同名资产。Windows 的正式版本号和签名更新清单仍按原规则推进。

## 二、Windows x64

[Release StringNote](../.github/workflows/release.yml) 可由 `v*` 标签触发，也可在 GitHub Actions 手动选已确认的版本标签运行。版本号含预发布后缀时应标成预发布，不应成为稳定版更新入口。

- Windows NSIS 主资产：`StringNote-Setup-<版本>-x64.exe`；便携版：`StringNote-Portable-win-x64-<版本>.zip`。
- Tauri 更新用安装包、同名 `.sig` 和 `latest.json`。Windows 工作流要求三者配套，版本与构建配置一致，且签名绑定目标版本和应用公钥。更新签名不是 Windows Authenticode 签名，不应混称。
- 2.0.x 过渡发布可按工作流生成旧 .NET Velopack 桥接资产。稳定版使用 `releases.win.json`，桥接安装程序为 `StringNote-Install-<版本>.exe`（生成时）。不要把它与新安装使用的 NSIS EXE 混为一谈。
- Windows 本机打包：`npm --prefix app/Xianpu.Tauri run tauri -- build --bundles nsis`。没有正式更新签名时，仅做隔离验收，不将其作为对外更新包。

### Windows 安装后从哪里启动

- Windows 包内更新带 `/UPDATE`。旧 Velopack 过渡安装可能还留有指向 `%LOCALAPPDATA%\StringNote\current\StringNote.exe` 的入口，而 Tauri NSIS 在根目录安装新版，且更新时不重建普通快捷方式。版本检查不能只看更新后自动启动的那一次。
- 安装钩子只处理默认当前用户安装目录下的新 `StringNote.exe` 已存在、且当前用户「桌面」或「开始菜单 → 程序」根目录里的 `StringNote.lnk` 仍确切指向上述旧路径的情况。不删除旧程序、不新建快捷方式、不改任务栏或自定义入口；跳过 `/NS`、非默认安装位置及经过重解析点的路径。手动覆盖安装若仍保留符合条件的旧入口，也走同一钩子；安装器原有的创建和卸载选项不变。
- 发布工作流在 NSIS 构建后运行 `./scripts/Test-WindowsUpgradeShortcuts.ps1`（使用 Tauri 缓存的 NSIS 3.13，或用 `-MakeNsis` 指定）。它用一次性目录和两个版本的标记程序，实际从桌面、开始菜单模拟目录的 `.lnk` 打开，检查进程路径、版本、参数和工作目录。不安装或运行正式软件。
- 发版前在一次性虚拟机或测试用户中留出两份旧入口，从上一正式版通过应用内更新走一遍，再退出所有弦笺进程，分别从桌面、开始菜单启动，核对进程路径和「关于与更新」版本、隔离曲库仍能读写。另测手动覆盖且不勾选新建桌面快捷方式。标记程序回归和打包通过都不能替代这两项正式包验收。

## 三、Android ARM64

Android 工程已在仓库中。使用合适的 JDK、SDK/NDK 与 Rust `aarch64-linux-android` target；以 [Gradle 配置](../app/Xianpu.Tauri/src-tauri/gen/android/app/build.gradle.kts)与 [Android CI](../.github/workflows/android-core.yml) 为准。目前最低 API 26，编译及目标 API 37，CI 的 NDK 为 r27c。

```powershell
# 仓库根目录，工具链就绪后：
npm --prefix app/Xianpu.Tauri ci
rustup target add aarch64-linux-android
npm --prefix app/Xianpu.Tauri run tauri -- android build --apk --target aarch64 --ci
```

- 查构建日志确认实际 APK 输出路径。未配置签名的 release 包不能直接发布。使用维护者保管的正式 Android 签名，先做 ZIP 对齐，再签名；证书私钥、密码及临时签名材料不得写进源码、日志、GitHub 资产或聊天。
- 生成 `StringNote-Android-<版本>-arm64.apk`，附同名 `.sha256`。用 `apksigner verify --verbose --print-certs` 对证书指纹，用 `zipalign -c -P 16 4` 检查 APK，并用 NDK `llvm-readelf -lW` 检查本机库各 LOAD 段的 16 KiB 对齐。
- 干净构建时确认同一次 Tauri 工具链生成了 `TauriActivity.kt` **以及** `app/proguard-tauri.pro`。若复用 Cargo 缓存后目录缺件，重新生成完整桥接并复核。仅有 Kotlin 源文件但缺 R8 保留规则，会让 release 包编译、安装都成功，却在启动时找不到 JNI 需要的 `getPluginManager()`。
- 用最终签名包在真机验证冷启动、关于页版本、同签名覆盖升级、口令/文件导入；要宣称后台续播、音频焦点与具体设备兼容已通过，须分别测试。Android ARM64 CI 生成调试 APK，覆盖 Kotlin 桥接、原生链接和 16 KiB ELF 检查，不生成正式签名 APK。
- 调试签名与正式签名不能互相覆盖。提示持有测试版的用户先导出整库 ZIP 到应用外并确认可读，再卸载安装正式版。

## 四、一起发布与复核

Windows 稳定构建先留 GitHub 草稿；双端同发时，Android 由维护者签名后手动附到同一份草稿。发布前核对草稿标签、Windows 安装包和更新签名、Android APK 与 SHA-256、两端适用范围和测试版迁移提醒。仅有公开的 Git 标签或源码压缩包不等于已发布。

### Windows 稳定更新与旧客户端

1. 验证 Windows 安装包、更新签名和版本（双端同发时也验 Android），然后**只把这份已验的 Windows 稳定发布**公开并选为仓库 Latest。CLI 对已有草稿可用 `gh release edit vX.Y.Z --draft=false --prerelease=false --latest`。已经发布的 2.0.x 用户仍访问 `releases/latest/download/latest.json`，不能靠新配置替他们改地址。
2. 新 Windows 客户端优先读取 `https://raw.githubusercontent.com/li-songbai/StringNote/windows-update-channel/latest.json`，保留原全仓 Latest 地址为第二端点。独立地址未初始化（404）或网络失败时仍可尝试旧地址。**已存在、格式正确但落后的清单不会自动回退**，所以 Windows 稳定发布后应紧接着同步独立通道；遇到缓存延迟，先查两个地址实际读到的版本。
3. 首次由维护者建立 `windows-update-channel` 分支（不要在 `main` 或该分支手写未经校验的 `latest.json`）。每次 Windows 稳定版公开并成为 Latest 后，从 `main` 显式运行 [Advance Windows stable update channel](../.github/workflows/advance-windows-stable-update.yml)，填正式版本和确认。它仅校验已有公开资产，下载并用应用公钥验证安装包签名，匹配后才把同一份清单写到数据分支，拒绝倒退。不改 Release 资产、不另发安装包、也不需要私钥。独立通道要求签名中绑定版本；如果旧正式包的签名未写入版本，等下一个合格稳定版再启用，继续走原地址。新服务未初始化前，不能把待启用地址当成线上已可用。
4. 复核两个清单及官网下载链接：两条清单预期同版本、同签名、同一个 Windows 安装包；用隔离 Windows 环境走一次上一正式版检查更新、下载和覆盖安装。不在维护者日常安装直接测试覆盖升级。如果独立通道同步失败，先保留当前可用通道、检查错误并补跑，不发布无签名替代清单。

### Android 单端与各端 Beta

Android 单发使用 `android-vX.Y.Z`，不上传 Windows `latest.json`，公开时明确关闭“设为最新版本”（CLI 创建或编辑用 `--latest=false`）。Android/Mac/Windows Beta 还要标为预发布（`--prerelease`）；不能推进 Windows 稳定通道。独立移动端或 Mac 发布之后，都应无登录检查 [仓库 Latest](https://github.com/li-songbai/StringNote/releases/latest) 仍是含有效 Windows 更新资产的正式版本。不要把已有公开正式标签或安装包重新指向另一版本。

## 五、公开后的渠道验收与提速

### 发布完成清单

1. 核对已公开 GitHub Release 的 tag、合并源码树、Windows 安装包与更新签名、Android 签名与构建号、macOS 两架构 Beta 说明和校验和。不把 tag 页的源码压缩包当安装包。
2. 更新官网 `docs/index.html`、`docs/download.html` 的版本标识、本次发布适用的下载入口和对应静态应用更新清单，走同一个文档 PR。PR 创建前核对所有文件名在公开 Release 的资产清单；合并后等 Pages 部署，**以无登录浏览实际线上页面为准**。不要只验仓库文件。未部署时直接发已公开 Release，标明「官网同步中」。
3. 从 `main` 运行 Windows 稳定更新通道，比较公开 Latest 内的 `latest.json` 与独立通道的版本、签名及下载 URL。首次需初始化 `windows-update-channel` 分支，不能手写清单替代校验工作流。失败要记录；404 时客户端仍可走 GitHub Latest 的既定回退，不宣称独立通道已就绪。
4. 记录每端产物/验签、页面上线时间和渠道状态。官网链接、旧客户端更新、新通道验收不要互相替代。后续自动化优先生成静态官网版本数据/文档 PR；不要让用户每次打开下载页都必须请求 GitHub API 才看得见版本。

### 2.0.3 实测瓶颈及优化顺序

- [Windows 发布流水线](https://github.com/li-songbai/StringNote/actions/runs/49791531850)：Windows runner 从启动到结束约 **18 分 36 秒**。Rust 缓存未命中：正式发布内重新检查约 **7 分钟**；NSIS 及更新签名构建约 **9 分钟**，其中 Rust Release 编译约 **8 分钟**。旧版 Velopack 桥接仅约 25 秒，不是主要瓶颈。
- Windows PR 的两个 workflow 重复了 npm 测试/构建及 Rust 检查。先取消同一 PR 的过期任务，并缓存现有重复检查；核实分支规则与历史触发范围后再合并两组重复步骤。课程、谱面、媒体与跨平台检查不降级。
- 优先在可信 `main` 预热 Windows Release 编译缓存，约束目标架构、工具链、锁文件和 profile，正式标签仍校验确切源码与签名。之后再考虑把精确标签的测试与签名构建并行，**都通过后才组装公开发布**。不用不可信 PR 的成品代替正式签名包。
- Mac CI 的通过产物应尽量在 GitHub 执行端取回并汇总草稿，核对 run、架构及产物摘要；Android 目前由本机按正式证书签名，可与其他平台构建并行。2.0.3 的 Intel 包经本地中转下载超时，后经云端完整取回并验 SHA-256。下一版记录缓存命中、关键步骤用时及草稿组装耗时，再判断节省了多少。

### CI 分流和 Android 编译缓存

- [分流规则](../scripts/ci-release-scope.mjs)以实际 Git 差异为准。已审核的官网页面、截图、样谱、静态检查和独立生成器只走轻量检查（下载和版本、更新清单、手册是否重建、资源及口令回归），不装 Rust、不编译三端。新静态路径先确认不会参与产品构建，再以**准确路径**及用例加入名单；不能将整个 `docs/**`、文件类型、工作流脚本或构建工具排除。官网试听生成器 `docs/scripts/render-practice.rs` 不属于应用 Cargo 工作区；修改它须按官网说明重新产出并验听样例，若同时改 Core 或共用工具仍跑三端。无法确认差异、未知路径以及 Core／共用应用改动，三端照跑；明确的平台改动只跑相应平台。Android/macOS PR 的分流步骤不使用路径触发器过滤，以免漏过未知文件；纯官网 PR 不排 Android APK 或 macOS runner。
- [Android 验证](../.github/workflows/android-core.yml)原样构建包含 Kotlin 桥的 ARM64 debug APK，随后校验 APK 中 native 库的 16 KiB ELF 对齐。缓存严格区分 runner 镜像/架构、Rust 编译器和 target、JDK、SDK/NDK、Gradle Wrapper/配置和锁文件。Rust 缓存绑定实际 `target-android-ci`，只复用下载和依赖编译产物；Gradle/npm 只保存 Wrapper、依赖下载和元数据。不缓存私密配置、项目 Gradle 状态、APK、调试/发布 keystore 或签名，不使用正式发版缓存。PR 只恢复；只有人工从 `main` 运行并验证成功才能保存缓存；不新增每次 push 或定时编译。
- **对比方式**：选同一个 `main` SHA，使用工作流的手动入口按顺序运行 `cold_cache=true`（跳过缓存读写）、`false`（预热，含保存）、`false`（计时）。只有最后一次日志/摘要确认精确命中，且 runner 架构、镜像、Rust/JDK/NDK 与前一次相同，才比较 Job 内时间；把排队、依赖恢复/上传、APK 构建和校验分别记下。可用 `gh run view RUN_ID --json jobs` 取 job/step 时间，Actions 日志确认命中和缓存体积；首次或键变化后的未命中不算热缓存测试。临近多条 Android PR 时才值得预热；执行量低或缓存已过期，不额外跑一次只为保存。
- [原 Android 验证样本](https://github.com/li-songbai/StringNote/actions/runs/50024205699)：执行 Job 约 6 分 13 秒，`npm ci` 和 APK 构建合计约 5 分 39 秒（未使用 Rust/Gradle 项目缓存）。这不是新缓存的提速结果；收益以实际同 SHA 的冷热验证为准。
- [macOS 历史双架构参考运行](https://github.com/li-songbai/StringNote/actions/runs/49825110513)：整体约 29 分 36 秒，ARM64 排队约 23 分钟、本体 6 分 35 秒，Intel Job 约 13 分 24 秒（后续含缓存回写常达 16～19 分钟）。两架构的 QA DMG 生成和校验分别约 10、13 秒；后续验证的是挂载后拷出的应用（含启动、实际窗口截图和 SQLite 检查），不能用直接打开构建目录代替。日常 PR 与分支默认只跑 Apple Silicon（`arm64`）以避开 `macos-15-intel` 编译与缓存回写瓶颈；需要云端产出双架构 QA 包时，通过手动触发勾选 `include_intel=true` 按需运行 Intel Job。

### 大功能变更与官网内容验收

各页面的分工、截图取舍和验收路径见[官网维护说明](WEBSITE.md)与[官网验收清单](WEBSITE-ACCEPTANCE.md)。文档按[文档索引](README.md)检查，源码与附件分别核验镜像。

- 触发条件：新增、移除或重做面向用户的功能，改变菜单、按钮或默认操作路径，或改变支持平台、发布渠道与安装方式。内部重构无需同步，但 PR 应写明原因。
- 功能 PR 列出受影响的页面、平台和版本：`docs/index.html`（价值主张与关键入口）、`docs/explore.html`（功能清单、演示和截图）、`docs/start.html`（上手步骤与常见问题）、`docs/USER_GUIDE.md`（实际菜单路径）。涉及下载或分享时再查 `docs/download.html`、更新清单、`docs/resources.html`；沿实际用户路径检视，不必每次改所有页面。
- 截图只在旧图误导时更新。用对应版本真实运行的应用和合成或获准公开的示例曲谱，标注平台、版本及布局；用旧图时标成历史，把演示和实拍分开。不公开日常曲库、设备标识、连接码或账号数据。重点覆盖改动入口，而不是只截首页。
- 发版前在 PR 对照产品实际入口、平台限制和图片；公开后无登录复核官网桌面与手机布局、下载/资源链接及新版操作。未公开的功能留在发布分支里，不提前宣传成已上线。

### 官网下载与应用内更新

- GitHub 是正式发行及签名产物的源头。官网首页链接统一进入下载页；下载页按操作系统与架构显示两条路，经核验的 Gitee 放前面，GitHub 原包放第二。便携 ZIP 当前只走 GitHub。
- 发布前在草稿核对标签、包内版本、Android 构建号、签名和渠道；公开后逐一复核官网展示、下载、当前版说明和 Windows 自动更新清单。任一入口没核验，标记待同步；只补跑失败步骤，不重打已通过的包。不把 Android 的官网覆盖安装说成应用内自动更新。
- Windows 保持 GitHub 签名更新通道。Android 2.0.4 起读取 `docs/updates/android.json` 并以系统 `versionCode` 判断新旧；主线 Mac Beta 更新模块读取 `docs/updates/macos.json`，匹配运行架构并按三段号比较。公开的 macOS 2.0.3 Beta 尚未包含该入口。两端都只在「关于与更新」手动检查，发现新版本才显示下载按钮，由浏览器下载并按系统提示安装，不后台更新、不跳过系统检查。已经安装的 2.0.3 不会因官网上线清单而出现新按钮，仍需先手动覆盖安装一次有该入口的新版。
- 更新清单只记录已公开且验收完成的对应平台包。先从无登录环境下载源包并比对 GitHub 记录的 SHA-256。Android 另读取实际签名 APK 的 ID 和构建号、确认同签名覆盖升级；Mac 检查两个架构实际对应且保留 Beta 说明。再用下面的脚本生成候选数据，检查 diff 后同官网一起走 PR。同版重跑必须得到相同 URL 与摘要，不允许降级或同版本替换。

```sh
# 示例：把 v2.0.4 换成实际公开标签，构建号换成从已验签 APK 读取的值。
gh api repos/li-songbai/StringNote/releases/tags/v2.0.4 > release.json
node scripts/prepare-app-update-manifest.mjs android release.json 2000400 > android-next.json
node scripts/prepare-app-update-manifest.mjs macos release.json > macos-next.json
```

生成物验过再覆盖对应的 `docs/updates/*.json`；单端发版只更新对应平台。合并部署后从公开 Pages 地址重新请求 JSON，走应用内「有更新 / 已最新 / 网络错误」，确认版本正确并能打开对应安装包。Gitee 继续作为官网手动下载首选，不承担应用内更新清单。

### Gitee 国内镜像

- 使用 [StringNote Gitee 镜像](https://gitee.com/li-songbai/stringnote)。同步代码或 tag 不等于复制 Release 附件。上传同一版原文件及对应校验值，不重新打包、不重签，不镜像应用更新清单。
- 未登录环境完整下载每个候选镜像附件，与 GitHub 正式包比对 SHA-256 后，才将对应文件提升为官网下载首选。尚未同步、不能匿名下载或校验失败的文件只保留 GitHub 链接。镜像失败单独补跑，不阻塞正式发行。例如 v2.0.3 的 Windows 安装器和双架构 macOS Beta DMG 曾有核验同版包；Android 专用标签与随后 Windows/Android 统一标签都要按**每个实际附件**重新核验。不要以 Gitee 仍有旧版 APK 作为当前版本已镜像的依据。
- [Gitee 官方发版文档](https://help.gitee.com/repository/release/create)列出默认单附件 100M、仓库总附件 1G，以仓库实有额度为准。不自动删除历史，不把自动化凭据写进源码或聊天。

### Gitee 发行版的单向自动镜像

[Mirror verified public releases to Gitee](../.github/workflows/gitee-release-mirror.yml) 只从 `li-songbai/StringNote` 读取已经公开的稳定 `vX.Y.Z` / `android-vX.Y.Z`。GitHub 发版事件可触发；`GITHUB_TOKEN` 发布不会递归触发同仓工作流时，来自本仓库 `main` 的可信「Advance Windows stable update channel」成功后会检查当前 Windows 稳定 Latest 作为兜底。自动发布 Android 单端后若未产生 GitHub 发版事件，维护者从 `main` 手工选实际标签。不会自动镜像独立 macOS Beta、草稿、预发布或仅有标签的版本，也不扫描/补传整个历史仓库。

- 在 **GitHub 的 StringNote 仓库**配置 Actions Secret `GITEE_RELEASE_TOKEN` ；默认使用 Gitee 仓库所有者登录名，使用专用维护账户时以非机密仓库变量 `GITEE_MIRROR_USERNAME` 指定登录名。按 [Gitee OpenAPI v5](https://gitee.com/api/v5/swagger) 与[发行版权限说明](https://help.gitee.com/repository/release/create)，只给 Gitee `projects` 仓库权限，账户需对镜像仓库有创建标签和发行附件权限；若 Gitee 不能把令牌本身限到单仓，优先使用仅对该镜像仓库有写权的专用维护账户。不使用 GitHub 写令牌，不把签名材料或账号密码当令牌，不将令牌填到命令行、工作流输入或日志。
- 首次先从 Actions 选择 `main`、填标签，保持 `apply` 未勾（只读），比对提交和校验结果。也可在任意可信克隆运行 `node scripts/sync-gitee-release.mjs --tag v2.0.5`；只读运行不需要 Gitee 令牌。只有维护者能在同仓 `main` 手动勾选 `apply`。有冲突时不勾，先查来源。
- 标签由 GitHub Git 服务按精确引用解析，并确认解引用提交在 GitHub `main` 历史且应用版本一致。已有 Gitee 标签必须指同一提交；冲突立即停，缺失时只推该标签原始对象（含可达提交）。**不写 Gitee main 或其他分支，不 force，不调用全仓镜像。** 独立的主线源码同步仍由维护者快进并核对；发行镜像不依赖官网先改链接。
- 附件只考虑同标签的 Windows NSIS、Android ARM64 APK、成对的 macOS 两架构 DMG（若一起收录于稳定发行）及其对应 `.sha256`。GitHub 的附件大小与 SHA-256 来自正式公开 API，并对匿名下载逐件重算；上游校验文件必须吻合对应包。有 Windows 安装器但 GitHub 没有其 `.exe.sha256` 时，可从已验证安装器摘要生成校验文本；已有 LF/CRLF 文本只验证、不替换。便携 ZIP、更新签名/清单、Velopack 桥接、源码压缩包不在范围。Mac 若只有一个架构，则停下，不把不完整记录误认为同步成功。
- 只创建缺失的发行版或附件，发现同名异内容、重复、同标签异提交都不替换/删除。匿名下载验不通过不构成镜像完成，不升为官网优先。单附件超过保守默认的 100 MB 则在写入前停；仓库总额、权限或审核被 Gitee 拒绝时保留 GitHub 下载，不删旧资产。一部分上传成功可以重跑：已验证的不会重复；请求超时先重查，不盲目再发写请求。工作流未借用缓存或上游草稿中的二进制，应用更新清单继续由 GitHub/Pages 管理。

## 本地构建空间

先用 `cargo metadata --offline --format-version 1 --no-deps` 查看实际 `target_directory`。可以把 Windows 与 Android 的 `CARGO_TARGET_DIR` 分开，放在有余量的磁盘。只有确认目标目录、没有活动构建并已保留所需安装包后，清理可重建的旧 debug 或历史打包目录。不要把 SDK、NDK、Cargo 下载缓存、曲库或签名当作临时编译文件清掉。

## macOS 双架构 Beta 与正式发布条件

- macOS 独立配置以 macOS 13 为候选最低版本；在 macOS 主机从应用目录运行 `npm ci` 和 `npm run tauri -- build --target aarch64-apple-darwin --bundles app,dmg -- --locked`。Intel 环境对应 `x86_64-apple-darwin`。不复用 Windows 更新清单和托盘；访达只关联专用的 .xianpu / .xianpupack，旧复合后缀仍可从应用内导入，不接管系统 JSON/ZIP。
- [macOS CI](../.github/workflows/macos-ci.yml) 默认在 Apple Silicon（`arm64`）运行 Rust 及前端检查、检查包内麦克风说明与 Mach-O 架构，并从挂载 DMG 拷出应用、用临时曲库验证两次启动与实际窗口截图；手动触发 `workflow_dispatch` 勾选 `include_intel` 时一并运行 Intel（`x86_64`）。Actions 里的 QA DMG **不是公开安装包**，不替代签名、Apple 公证或实际 Mac 验收。
- 升级为 macOS 正式版前按 [Tauri macOS 签名与公证](https://v2.tauri.app/distribute/sign/macos/) 使用 Developer ID Application 证书和 Apple 公证。签名材料使用受控密钥，不进 Git、不发到聊天。检查最终安装包的签名、Gatekeeper 评估和公证票据；以下载到干净 Mac 的原样 DMG 做双击安装，不要求用户关闭 Gatekeeper。
- 实机逐项确认：首次启动、关闭后重开、Dock 唤回最小化窗口、访达打开展示确认、⌘O 选谱或练琴包、练琴全屏与退出、谱面保存和恢复、Finder 打开曲库、吉他示范与伴奏循环、首次授权和拒绝麦克风后的调音器行为。桌面应用包能启动不代表麦克风和播放通过；完成前不把 macOS 状态改成正式发布。

正式候选包可在 Mac 上运行 `bash scripts/verify-macos-release.sh /path/StringNote.dmg arm64`（Intel 改为 `x86_64`）。它验原样 DMG、公证票据、包内架构、Developer ID、Hardened Runtime 和录音权限，不代替真实调音或快进、变速、循环的体验验收。
