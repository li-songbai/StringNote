# AGENTS.md — 弦笺 (StringNote) 开发协作指南

本文档为 AI 编程助手与协作者提供 **弦笺 (StringNote)** 仓库的结构说明、架构约定、构建与发布流程，确保后续迭代保持风格一致与质量稳定。

---

## 1. 项目概览

- **项目名称**：弦笺 · StringNote（`Xianpu.Desktop`）
- **定位**：面向 Windows 的轻量原生吉他弹唱与指弹记谱工具（WPF / .NET 10）
- **核心工作流**：LRC / 文本 / AI 识谱导入 → 谱面可视化标记左手和弦与六线谱（TAB）→ 段落编排与多段叠行排版 → 导出高清 PNG 曲谱 / `.xianpu.json` 分享
- **目标平台**：`net10.0-windows`（纯 WPF，引入 `CommunityToolkit.Mvvm`、`Microsoft.Data.Sqlite`、`MeltySynth`、`NAudio`、`SoundTouch.Net`、`AlphaTab`、`NuGet.Versioning`、`Velopack`、`ZXing.Net` 与 MIT 现代组件库 `WPF-UI` / `WPF-UI.Tray`）

---

## 2. 目录与模块结构

Rust 迁移实验使用根目录 Cargo 工作区。 `crates/score/` 提供旧曲谱和练琴包读取、LRC / TXT 歌词导入、UTF-16 和弦字位编辑及兼容 JSON 输出，可运行 `cargo test --workspace` 验证。
`crates/score/src/pack_export.rs` 写入旧版练琴包使用的曲谱 JSON、伴奏设置和音频条目。
`crates/score/src/legacy_share.rs` 解码旧版 WPF 的 v1 和 v2 分享口令，包括带六线谱技巧、节奏与调弦的 v2 正文。
`crates/score/src/tab.rs` 提供兼容旧曲谱的六线谱结构及基础品位编辑。Tauri 的 `src/tab.ts` 在谱面预览与 PNG 中共用六线谱绘制。
`crates/score/src/tab/ascii.rs` 将六行 ASCII 文本谱解析为可编辑的六线谱小节。
`app/Xianpu.Tauri/src/components/tab-workbench.tsx` 提供独立六线谱编辑窗口，复用曲库编辑事务和谱段试听。
`crates/score/src/tab/playback.rs` 将反复、时值、休止、弦号和连音转换为共享的六线谱试听事件，`crates/audio/` 按弦分配 SoundFont 通道，生成试听音频并通过 Rodio 输出。
`crates/audio/src/soundfont.rs` 使用 RustySynth 渲染旧版内置吉他采样。 `crates/library/src/backup.rs` 负责整库 ZIP 快照、校验和恢复。
`crates/score/src/tab/expression.rs` 转换旧版推弦、揉弦和切音标记，`crates/audio/src/tab_expression.rs` 对推弦曲线插值并生成打板与制音弦瞬态。
`crates/score/src/chord_transpose.rs` 提供半音及按调名移调。 `chord_voicing.rs` 读取从旧版 `ChordCatalog.All` 导入的内置指法清单，并根据相邻和弦择优。
Tauri 的 `src/score.ts` 基于同一组歌词和 TAB 绘制块生成连续谱面或 A4 分页， `src-tauri/src/print_pdf.rs` 将页面图像封装为 A4 PDF。
`app/Xianpu.Tauri/src/components/score-playhead.tsx` 使用谱面共有布局和 Rust 输出的分次小节时间线绘制预览游标，并将小节跳转与循环操作交给伴奏播放控制。
`app/Xianpu.Tauri/src/components/tuner.tsx` 管理麦克风监听、调音显示和参考音，`src/pitch.ts` 实现带通滤波和 YIN 基频检测，`src/tunings.ts` 与 AI 导入共用调弦表。
`app/Xianpu.Tauri/src/theory.ts` 提供音阶、CAGED 和每弦三音把位，`src/components/theory-studio.tsx` 提供可试听的乐理指板。
`crates/score/src/theory_chords.rs` 提供按调弦推导和弦指法与按选弦识别和弦，供指板和六线谱回放共用。
`app/Xianpu.Tauri/src/theory-drill.ts` 从迁移的 39 套预设生成跟练与 TAB，`src/components/theory-drill.tsx` 与 `src/theory-drill-log.ts` 使用音频时钟调度预备拍和循环，并记录每日练功打卡及多课 A4 练习册 PDF 导出。
`app/Xianpu.Tauri/src/theory-groove.ts` 与 `src/components/theory-groove.tsx` 提供顺阶和弦进行编排与 16 套右手伴奏律动型试听及六线谱生成。
`app/Xianpu.Tauri/src/ear-trainer.ts` 与 `src/components/ear-trainer.tsx` 提供五阶练耳训练、主音持续音 Drone、音级倾向解决回放与真歌音频 Chroma 定调检测。
`app/Xianpu.Tauri/src/theory-lessons.ts`、`src/theory-lessons.json` 与 `src/components/theory-lessons.tsx` 提供四阶 28 节乐理课、术语卡、对比切换及指板联动随堂闯关。
`app/Xianpu.Tauri/src/harmony.ts` 与 `src/components/harmony-assistant.tsx` 提供全曲和声功能透视（顺阶/副属离调/借用色彩）与零大横按最佳变调夹选调推荐。
`app/Xianpu.Tauri/src/midi-export.ts` 提供零依赖标准 MIDI（SMF Format 1）多轨导出，`src/share-code.ts`、`src/share-card.ts`（`qrcode` + `jsqr`）与 `src/components/share-panel.tsx` 提供 2 行隐形口令、`XIANPU://gz/` 紧凑口令、PNG `tEXt` 隐形曲谱嵌入及 1080×540 二维码曲谱名片卡导出与贴图识别还原。
`app/Xianpu.Tauri/` 使用 React、Tailwind CSS v4、shadcn/ui（`src/components/ui/`）、Zustand 和 Lucide。 `src/session.ts` 分别维护曲谱会话与播放进度，进度输出单独订阅时钟。可在该目录运行 `npm run tauri -- dev` 启动实验版。Rust 曲谱集成测试可单独运行 `cargo test -p stringnote-score`。
`app/Xianpu.Tauri/src/components/paper-editor.tsx` 使用谱面共有布局中的字位和指法图坐标，提供连点、键盘走位、把位替换和原位断句。`src/chord-diagram.ts` 的指法绘制供谱面预览、PNG 和 A4 PDF 共用，曲库事务保存把位与断句历史。
`app/Xianpu.Tauri/src/components/score-header.tsx` 在写谱页头编辑原调、选调、变调夹与 BPM，通过曲库历史事务保存。PNG 与 A4 PDF 使用包含曲名和谱头信息的打印布局。
`app/Xianpu.Tauri/src/components/score-arrangement.tsx` 提供写谱编排菜单。`crates/score/src/lyric_edit.rs` 在插入或移动段落时重定位已有六线谱间奏，叠行改词沿用和弦字位映射。
`app/Xianpu.Tauri/src/components/library-category-menu.tsx` 提供写谱曲库的自定义分类管理，曲库在单个事务中更新受影响曲谱及各曲历史。`lyric_edit.rs` 的自动分段用重复歌词和句长分析新增段落起点，保留原有标题和间奏。
`app/Xianpu.Tauri/src/components/add-palette-chord.tsx` 在写谱工具栏添加当前曲谱按调保存的自定义和弦。`crates/score/src/chord_edit.rs` 校验词谱字位和自定义指法，并接入全曲把位优化。
`crates/audio/src/backing_stream.rs` 从曲库音频路径分块解码，后台使用 WSOLA 做不变调变速，通过有界队列将 PCM 交给 Rodio，并按输出帧数换算 A/B 循环内的原音频位置。
`crates/library/` 提供 WAL SQLite 曲库、FTS5 中文子串搜索、按 SHA-256 去重的伴奏资源及旧版 SQLite 备份导入。实验版默认写入 Tauri 应用数据目录，可用 `XIANPU_TAURI_DATA_DIR` 指定隔离测试目录。
`crates/library/src/history.rs` 将曲谱编辑、压缩历史快照、版本校验和搜索索引更新置于同一事务。撤销与重做也递增曲谱版本，避免旧窗口覆盖最新曲谱。
`app/Xianpu.Tauri/src/components/metronome.tsx` 打开曲谱时读取 BPM 初值，通过共享 Rodio 输出启动独立木鱼节拍器。`crates/audio/src/practice_mix.rs` 按伴奏输出帧混入跟拍与选定六线谱段。
`app/Xianpu.Tauri/src/guitar-pro.ts` 按需加载 AlphaTab Web 核心，用于 Guitar Pro 六弦轨道筛选和旧版兼容 TAB JSON 转换，转换结果复用曲库导入命令。
`app/Xianpu.Tauri/src/ai-score.ts` 提供外部 AI 识谱提示词和紧凑 JSON 转换。新曲谱使用曲库导入命令，追加使用带版本检查的曲库编辑事务。
`app/Xianpu.Tauri/src/ai-arrangement.ts` 生成两阶段电吉他编排提示词和指板速查，`crates/score/src/arrangement.rs` 从当前曲谱提取实际音高调性与和弦。`src/ai-lyrics.ts` 处理空格、和弦字位和试排合句。`src/ai-solo-edit.ts` 提供同音换把及音高、品位与重复提示。

```text
StringNote/
├── app/Xianpu.Desktop/          # 核心 WPF 桌面应用（.NET 10）
│   ├── ViewModels/              # MVVM 视图模型（CommunityToolkit.Mvvm）：MainViewModel、PracticeViewModel
│   ├── Services/                # 纯逻辑应用服务：SqliteLibraryRepository（WAL SQLite + FTS5 全文索引）、MediaAssetStore（assets/ 受控音频去重仓库 + 文件头魔数校验）、SoundFontGuitarEngine（MeltySynth 立体声实录吉他引擎：内置 Martin 6 弦钢弦 48kHz + FreePats CC0 Fender 电吉他 + 尼龙古典 + Martin/Fender 音箱箱体 DSP + 15 路旋律通道隔离与 ±12 半音 RPN 滑音/揉弦/CC11 快释止音 + 四音色独立自定义 .sf2 槽位）、WinWaveOutPlayer（NAudio WaveOut 主输出与 WASAPI 回退、独立软件增益、连续循环与设备播放时钟）、Pcm16WaveWriter（由 NAudio 封装试听、预备拍和节拍器的 PCM16 WAV）、ScoreShareCodec（v2 列式二进制 + 自适应 GB18030/UTF-8 + Brotli + CRC32 压缩引擎、Unicode 变体选择符 2 行隐形口令、XIANPU://v2/v1 兼容编解码与 PNG tEXt 隐形曲谱数据嵌入/提取）、ScoreShareCardService（弦笺曲谱名片卡 1080×540 演出票根风高清绘制 + ZXing.Net 二维码编解码，支持微信免原图拖图与 Ctrl+V 贴图导入）、PracticePackService（`.xianpu.zip` 伴奏练琴包单文件打包/解包与 SQLite 三表重映射/SHA-256 去重）、WinAudioDeckBackend（NAudio 3.x + SoundTouch.Net 零拷贝流式变速不变调/升降调伴奏引擎 + 声卡硬件 DAC 时钟同步）、WinMediaFoundationDecoder（零依赖 Media Foundation PCM 解码）、PitchDetector（带通滤波 + 亚谐波防跳八度 YIN 高精度吉他基频检测）、WinMicCaptureService（winmm 实时多设备录音）、MidiExporter（零依赖 SMF Format 1 标准 MIDI 导出）、SongUndoManager、IDialogService / WpfDialogService
│   ├── Models.cs                # 数据模型：LibraryData、SongModel、LyricLine、ChordPlacement、TabSection/TabBar/TabNote、MediaAssetRecord/AudioDeckTrackRecord 等
│   ├── LibraryStore.cs          # 本地曲库持久化门面（默认 %LocalAppData%\Xianpu\stringnote.db，支持旧版 library.json 自动迁移、XIANPU_DATA_DIR 覆盖、.db/.json 整库备份与 .xianpu.json 单曲分享）
│   ├── MainWindow.xaml(.cs)     # 主窗口生命周期、选歌协调与视口缩放（按职责拆分为 MainWindow.ChordPopover.cs / MainWindow.InlineLyric.cs / MainWindow.EditingAndIO.cs / MainWindow.Library.cs / MainWindow.UndoAndSettings.cs / MainWindow.Practice.cs / MainWindow.UpdatesAndChrome.cs）
│   ├── ScoreSurface.cs          # 核心自绘谱面画布（流式合行/单行/双栏、原位歌词坐标映射、和弦拖拽、键盘走位、叠行歌词、六线谱嵌入与 PNG 导出；拆分 ScoreSurface.Printing.cs 处理 A4 分页打印）
│   ├── ScoreSurface.VocalImport.cs # AI 弹唱谱按带指法图的谱面宽度试排合句，并检查 A4 分页
│   ├── LyricLineEditHelper.cs   # 谱面原位改词与断句时的和弦字位跟随平移、叠行同步切分与智能 CJK 冗余空格紧凑排版算法
│   ├── ChordCatalog.cs          # 各调常用和弦、开放/横按指法库、候选把位集合与按调自定义和弦持久化
│   ├── ChordVoicingEngine.cs    # 零依赖乐理和弦解析、逆向点弦识和弦（IdentifyChordFromFrets）与全调弦人体工学把位推导引擎
│   ├── ChordVoicingOptimizer.cs # 上下文感知全曲和弦把位联合寻优器（Viterbi 动态规划：兼顾单和弦易按度与相邻和弦换把位移/同品横按/保留指衔接）
│   ├── ChordVoicingPickerDialog.cs # 可视化把位指法卡片选择器（多把位六弦图预览、衔接位移提示、试听与全曲同名替换）
│   ├── SongHarmonyAnalyzer.cs   # 全曲和声功能透视（顺阶/副属离调/同主音借用/经典套路识别）与零大横按最佳变调夹选调优化引擎
│   ├── HarmonyAssistantDialog.cs # 谱头「★ 选调/和声」智能变调夹推荐与全曲和声透视弹窗
│   ├── MusicTheoryCatalog.cs    # 乐理指板核心引擎（拆分 MusicTheoryCatalog.Lessons.cs）：9 种调弦、20 种音阶、CAGED 五色拼图（含音阶自适应完整品界）/3NPS 七把位、三弦组紧排三和弦/R-3-7 壳和弦/同把位声部连接、临时首调单和弦离调编配引擎（2–5–1 / 副属 / 三全音代理 / 经过减七 / 后门进行）、四阶 28 节双轨乐理与扒谱课（中英术语卡 + V1–V5 指板教学图层）
│   ├── GuitarAudioService.cs    # 立体声实录吉他音频播放服务（优先调用 MeltySynth + Martin 钢弦 / Fender 电吉他 / 古典尼龙 .sf2 + Martin D 桶/Fender 弹簧混响/电子管过载箱体 DSP + 14-bit 推弦揉弦 + 整小节伴奏型无缝渲染，找不到 .sf2 时自动回退 Karplus-Strong 合成器）
│   ├── FretboardCanvas.cs       # 0–17 品全景 2D 矢量交互指板（枫木/玫瑰木、变调夹、CAGED 五色拼图框、双音胶囊、靶向音染色、跟练下一音预判轨迹箭头与重音光环）
│   ├── ScaleDrillCatalog.cs     # 指板练功房核心算法引擎：39 套渐进训练（爬格子、跨把位滑音、模进重音移位、跳音、顺阶琶音、五度圈、顺阶 3/6/10 度双音 Double Stops）
│   ├── ScaleDrillStageView.cs   # 「⚡ 指板练功房」互动跟练台（每日连播日课、五度圈转盘 HUD、BPM 成长折线轨迹、动态游标 TAB、A–B 循环与练习册打印）
│   ├── GroovePatternCatalog.cs  # 右手伴奏律动型工坊引擎：16 套指弹分解 / 民谣扫弦 / 打板切音 / 闷音驱动 / R&B 与 Bossa 切分自动编配 TAB
│   ├── EarTrainerEngine.cs      # 练耳与扒谱核心算法引擎（听音定调、音级倾向解决、曲库真歌盲扒抽取、零依赖 WAV + Media Foundation Chroma 调性检测）
│   ├── EarTrainerStageView.cs   # 「👂 练耳扒谱室」五阶盲听与真歌定调实战台（含 EarTrainerStageView.AudioDeck.cs 左右分栏真歌定调台、Drone 持续音、贝斯滤镜、A/B 色彩对比与每日 5 分钟热身）
│   ├── DrillWorkbookDialog.cs   # 多课合集指板练习册 A4 防断行分页打印 / PDF / 长图导出弹窗
│   ├── TheoryStudioView.cs      # 共用 0–17 品互动指板双工作区主机：「⚡ 每日练功」（今日打卡条 + 指板练功房 / 五阶练耳）与「🧭 扒谱与指板」（真歌扒谱定调 / 和弦解剖与点弦 / 进行与 16 套律动 / 四阶 28 节乐理课 / 收集本）
│   ├── ChordDiagramView.cs      # 六弦和弦指法图渲染组件
│   ├── ChordTranspose.cs        # 全谱半音升降调与按调名批量移调逻辑
│   ├── CustomChordDialog.cs     # 按调号新增/编辑自定义左手和弦与指法图弹窗
│   ├── LrcImporter.cs           # LRC / 纯文本歌词编码识别（UTF-8/GBK/GB18030）、元信息提取与过滤
│   ├── Services/GuitarProImporter.cs # AlphaTab 解析 Guitar Pro，保留六弦轨调弦、弱起与变拍号并映射到可编辑 TAB
│   ├── PartAnalyzer.cs          # 歌曲段落结构分析（前奏/主歌/副歌/桥段/尾奏等）与重复段识别
│   ├── PartArrangeDialog.cs     # 段落编排与顺序调整弹窗
│   ├── InsertPartDialog.cs      # 插入段落（含引用段/六线谱段）弹窗
│   ├── StackedLyricDialog.cs    # 多段歌词叠行排版与字位对齐编辑器
│   ├── TabEditorWindow.cs       # 独立六线谱（TAB）编辑器（节奏时值、扫弦、技巧标注、反复记号、A–B 小节循环、50%–100% 变速、4 拍预备拍、木/电音色试听、Alt+↑/↓ 同音移把位与联动编辑）
│   ├── TabPainter.cs            # 六线谱矢量绘制引擎（供编辑器与主谱面/PNG 导出共用）
│   ├── AiScoreImporter.cs       # 外挂式 AI 识谱导入与编排 Prompt 模板（识谱导入：弹唱谱含 tabs / 指弹谱 / 电吉他谱；AI 编排：两阶段乐手参考电吉他编排）、容错 JSON 解析器、自动分类/歌词紧凑压缩与 Solo 本地体检
│   ├── AiImportDialog.cs        # AI 识谱导入与电吉他编排弹窗（识谱导入 / AI 编排双区切换、6 位经典乐手参考预设 + 自定义输入、可选曲谱/指板上下文附带）
│   ├── SettingsDialog.cs        # 设置与曲库备份弹窗（自定义数据目录、自动历史快照、整库导出/恢复）
│   ├── TunerDialog.cs           # 零依赖多调弦实时麦克风调音器弹窗（9 种调弦/半音阶、YIN 指针表盘、点击弦钮听基准音与单弦锁定）
│   ├── MetronomeService.cs      # 零依赖内置节拍器（内存合成木鱼音效 + 防漂移节拍调度）
│   ├── AppDialogs.cs            # WPF-UI 共用弹窗外壳、设计令牌和由 AsyncRelayCommand 驱动的可取消进度窗口
│   ├── AppIcons.cs              # 统一 1.5px 单色矢量 Path 图标库（替代系统卡通 Emoji，自动继承父控件前景色）
│   ├── TrayService.cs           # Windows 系统托盘图标与最小化驻留服务
│   ├── UpdateService.cs         # GitHub Releases 更新检查，按安装方式使用 Inno 覆盖升级或 Velopack 差量更新
│   └── Assets/                  # StringNote.ico（多尺寸应用/托盘/安装包图标，EmbeddedResource）、logo64.png（顶栏品牌标识，WPF Resource）
├── installer/StringNote.iss     # Inno Setup 6 安装包脚本（Per-User 免 UAC 安装、.xianpu.json 关联）
├── tests/Xianpu.Desktop.Tests/  # xUnit 单元测试：CoreLogicTests（移调、LRC、段落分析、AI 导入、和弦引擎、TAB 回放与曲库备份）、ViewModelTests、EarTrainerEngineTests、SqliteStorageTests
├── docs/                        # GitHub Pages 静态官网（index.html / styles.css / app.js / FEATURES.md / logo.png / favicon.png；app.js 通过 releases/latest 仅展示正式版）
├── .agent/skills/               # 项目级 Antigravity Skills：stringnote-wpf-ui（WPF-UI 视觉规范与反廉价感审查技能）
├── .github/workflows/
│   ├── ci.yml                   # Push/PR 自动在 windows-latest 上验证 .NET 10 Release 构建与单元测试
│   └── release.yml              # Windows 安装包、便携包和 GitHub Release 发布流程
├── Build.ps1                    # 本地 Windows 构建与打包脚本
├── scripts/ReleasePackaging.ps1 # 本地与 CI 共用的安装包版本路由和 Velopack 打包入口
├── DESIGN.md                    # 视觉与 UI 设计系统规范（色板/字号/间距/WPF-UI 迁移规范与验收清单）
├── LICENSE                      # 非商业用途许可协议（个人免费使用，禁止商用）
├── 启动弦谱.cmd                 # 根目录快捷启动脚本
└── README.md                    # 项目中文说明文档
```

---

## 3. 设计与代码约定

### 3.1 视觉与 UI 规范（详见 [`DESIGN.md`](DESIGN.md)）
- **唯一视觉规范源**：WPF 界面规范以根目录 [`DESIGN.md`](DESIGN.md) 为准；Rust / Tauri / React 前端 UI 设计与工程规范以 [`docs/REACT-UI-DESIGN.md`](docs/REACT-UI-DESIGN.md) 和 [`docs/ENGINEERING-STANDARDS.md`](docs/ENGINEERING-STANDARDS.md) 为准，禁止临时发明未登记的散落 RGB 色值、原生未换皮控件或新增系统彩色 Emoji。
- **核心色彩体系（Modern Light Acoustic Studio）**：
  - 品牌强调色（松林绿）：`#236B46`（Hover `#1B5437`，浅底 `#EEF6F1`，浅边 `#C5E0CF`）
  - 中性底色与纸面：画布 `#F4F4F5` / 次级 `#FAFAFA` / 纸面 `#FFFFFF` / 边界 `#E4E4E7`
  - 文本层级：主墨 `#18181B`、正文 `#3F3F46`、次要 `#71717A`
  - 警示色：`#DC2626`（Hover `#B91C1C`）
- **弹窗与小屏规范**：弹窗统一遵循 [`DESIGN.md`](DESIGN.md) 与 `AppDialogs` 规范，按 `SystemParameters.WorkArea` 限制最大宽高，保证 13 寸小屏（1366×768 / 125%–150% 缩放）完整可见。
- **第三方 NuGet 依赖规范（确认制，不静默引入）**：
  - 核心领域逻辑（谱面渲染、和弦引擎、曲库等）保持自控；涉及复杂底层设施（如音频混音/DSP、变速变调、乐谱格式解析、AI 推理等）时，**优先评估并复用成熟、活跃、协议友好（MIT / BSD / Apache-2.0 / MPL-2.0 / LGPL）的第三方库**，避免重复手搓脆弱的底层轮子。
  - **禁止静默引入**：新增任何 NuGet 依赖前，必须先向开发者说明「包名、开源协议、预计体积增量、替代/解决的问题」，经确认后再写入 `.csproj`。

### 3.2 数据与兼容性
- **本地数据路径**：默认 `%LocalAppData%\Xianpu\stringnote.db`（WAL 模式 + FTS5 索引），托管音频等二进制资源存放于 `assets/` 目录（按 SHA-256 去重）；检测到旧版 `library.json` 时自动无损迁移并归档至 `backups/`；测试或隔离环境可通过环境变量 `XIANPU_DATA_DIR` 指定目录。
- **Schema 与 JSON 演进**：修改 `Models.cs` 或 SQLite 表结构时务必通过 `schema_meta` 保持向后兼容，并在 `LibraryStore.NormalizeSong` 中做好旧版 `.xianpu.json` / `library.json` 的兼容。
- **纯 WPF 依赖**：已完全移除 `UseWindowsForms` 与 `System.Drawing` 依赖，系统托盘统一由 `WPF-UI.Tray` 纯 WPF Fluent 控件驱动。

### 3.3 谱面与绘制原则
- **所见即所得**：主谱面 `ScoreSurface` 与 `TabPainter` 渲染逻辑同时服务于屏幕显示与高清 PNG 导出；导出 PNG 时不得将选中框、光标或悬停高亮画入图片。
- **和弦与字位**：`ChordPlacement` 支持 `Position` 与 `BeforeChar`（字前/字上定位），修改渲染时注意保持光标指示线位于歌词行内且不穿过指法图。

---

## 4. 构建、验证与发布

> 注意：本项目目标框架为 `net10.0-windows`，完整编译与桌面 GUI 运行需在 Windows 环境（或 GitHub Actions `windows-latest`）执行。

### 本地构建（Windows PowerShell）
```powershell
# 调试构建
dotnet build app/Xianpu.Desktop/Xianpu.Desktop.csproj

# 框架依赖打包
pwsh -ExecutionPolicy Bypass -File .\Build.ps1

# 自包含单文件打包 + Inno Setup 安装包（需安装 Inno Setup 6）
pwsh -ExecutionPolicy Bypass -File .\Build.ps1 -SelfContained -Version 1.0.0
```

### 分支与合并流程
- `main` 已开启分支保护，要求 `build-windows` 检查通过；所有改动请走 `feature 分支 → PR → CI 通过 → 合并`。

### 发布新版本
1. 更新 `app/Xianpu.Desktop/Xianpu.Desktop.csproj` 中的 `<Version>`。
2. 同步更新 `README.md`（及必要时更新 `docs/` 官网展示内容）。
3. 提交代码并打上语义化标签推送，触发 `.github/workflows/release.yml` 自动构建并发布到 GitHub Releases：
   ```bash
   git tag v1.0.1
   git push origin main --tags
   ```
   版本号含 `-`（如 `beta`）会标记为 GitHub Pre-release。Velopack 预览版使用 `win-preview` 渠道，Velopack 正式版使用 `win` 渠道。旧更新器与官网展示正式版。
4. `v1.6.6` 及更早版本使用 Inno。从 `v1.6.7` 起增加 Velopack 安装包，并保留以 `StringNote-Setup-` 开头的旧安装更新入口。Inno 的 `AppId` 与安装目录（`%LocalAppData%\Programs\StringNote`）用于原地覆盖旧安装。

---

## 5. 文档同步要求

每当新增用户可见功能或更改快捷键、文件格式、导入方式时，请同步检查并更新：
1. `README.md`：核心功能清单与使用说明。
2. `docs/index.html`：GitHub Pages 官网功能亮点与版本说明。
3. `AGENTS.md`：若有新增核心模块、目录或构建变更，及时补充模块索引。
