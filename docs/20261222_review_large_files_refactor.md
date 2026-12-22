# 弦笺全库超大单文件扫描与模块化拆分评估报告（2026-12-22）

> **扫描范围**：`release` 分支提交 `51bd0c1` 后的全部源码文件（`.ts` / `.tsx` / `.rs` / `.css` / `.kt` / `.js` / `.mjs`，已排除 `node_modules`、`dist`、`target`、`build` 及二进制资产）。
> **评估原则**：不以「行数多就一律机械拆分」为目标，而是结合**职责耦合度、修改频率、AI/人工阅读心智负担、单测独立性与重构风险**，区分「高收益必拆（P0/P1）」「顺手拆（P2）」与「暂保持内聚（观察区）」。

---

## 0. 全库超大文件全景榜单（Top 22）

全库共扫出 **14 个超 1,000 行生产源码文件**，以及 **2 个 ~2,000 行总控测试文件**、**1 个 ~1,700 行官网样式表**：

| 排名 | 文件路径 | 总行数 | 生产行 | 内联测试行 | 体积 | 拆分优先级 | 一句话诊断 |
| :---: | --- | ---: | ---: | ---: | ---: | :---: | --- |
| 1 | [app/Xianpu.Tauri/src-tauri/src/lan_nearby.rs](../app/Xianpu.Tauri/src-tauri/src/lan_nearby.rs) | **3,145** | 2,523 | 622 | 114.6 KB | **P0** | 全库第一巨无霸：协议类型 + 状态机 + TLS 帧层 + V1/V2 收发循环全塞单文件 |
| 2 | [crates/library/tests/storage.rs](../crates/library/tests/storage.rs) | **2,059** | — | 2,059 | 94.1 KB | P2（测试） | 59 个集成测试混装，查某类回归用例定位慢 |
| 3 | [app/Xianpu.Tauri/tests/suite.ts](../app/Xianpu.Tauri/tests/suite.ts) | **1,824** | — | 1,824 | 98.8 KB | P2（测试） | 单文件聚合 10+ 模块单测，且只能走 CJS 打包 |
| 4 | [app/Xianpu.Tauri/src/app.tsx](../app/Xianpu.Tauri/src/app.tsx) | **1,790** | 1,790 | 0 | 91.9 KB | **P0** | 全局总控组件：30+ 状态、多条业务链、10+ 弹窗 JSX 强耦合 |
| 5 | [docs/styles.css](../docs/styles.css) | **1,690** | 1,690 | 0 | 38.8 KB | 暂观察 | 静态官网单 CSS，发布改动低频，可保持或按区块注释即可 |
| 6 | [app/Xianpu.Tauri/src-tauri/src/backing.rs](../app/Xianpu.Tauri/src-tauri/src/backing.rs) | **1,671** | 1,226 | 445 | 62.6 KB | **P1** | 混装和弦试听、独立节拍器、六线谱试听、伴奏播控与引导缓存 5 大块 |
| 7 | [app/Xianpu.Tauri/src-tauri/src/lib.rs](../app/Xianpu.Tauri/src-tauri/src/lib.rs) | **1,662** | ~1,450 | ~210 | 58.3 KB | **P0** | Tauri 根入口堆积 55+ 个 IPC 命令，涵盖 8 个独立业务域 |
| 8 | [app/Xianpu.Tauri/src/components/tab-editor.tsx](../app/Xianpu.Tauri/src/components/tab-editor.tsx) | **1,618** | 1,618 | 0 | 98.3 KB | **P0** | 单组件包办 Canvas 谱面、品位输入状态机、小节块、ASCII 导入、3 个右侧面板 |
| 9 | [app/Xianpu.Tauri/src/components/backing.tsx](../app/Xianpu.Tauri/src/components/backing.tsx) | **1,571** | 1,571 | 0 | 77.4 KB | **P0** | 播控状态机 + 60 FPS 时钟 + 快捷键 + 5 个弹窗面板 + 桌面/Android 双渲染树 |
| 10 | [crates/score/src/lyric_edit.rs](../crates/score/src/lyric_edit.rs) | **1,380** | 1,380 | 0 | 56.8 KB | **P1** | 890 行超大 `impl Score` 混装叠行、分句、段落编排与 UTF-16 字符对齐算法 |
| 11 | [crates/audio/src/soundfont.rs](../crates/audio/src/soundfont.rs) | **1,256** | 948 | 308 | 51.7 KB | **P1** | SF2 二进制校验 + ITU-R K 加权响度校准 + MIDI 通道合成引擎三合一 |
| 12 | [app/Xianpu.Tauri/src/components/theory-studio.tsx](../app/Xianpu.Tauri/src/components/theory-studio.tsx) | **1,254** | 1,254 | 0 | 78.4 KB | **P1** | 指板/CAGED/和弦解剖/课程/伴奏律动 5 个子视图状态集中于父组件 |
| 13 | [crates/score/src/tab.rs](../crates/score/src/tab.rs) | **1,210** | 1,210 | 0 | 48.2 KB | P2 | 已拆出 `ascii/block/expression/playback`，剩余主要是 `TabEdit` 560 行分发器 |
| 14 | [app/Xianpu.Tauri/src/components/theory-drill.tsx](../app/Xianpu.Tauri/src/components/theory-drill.tsx) | **1,150** | 1,150 | 0 | 65.1 KB | **P1** | Web Audio 实时节拍调度引擎（~400 行）与练功 UI 渲染耦合在单组件内 |
| 15 | [app/Xianpu.Tauri/src/components/nearby-foreground.tsx](../app/Xianpu.Tauri/src/components/nearby-foreground.tsx) | **1,139** | 1,139 | 0 | 54.8 KB | **P1** | Context 生命周期/前后台状态机与配对/传输/确认弹窗 UI 混写 |
| 16 | [app/Xianpu.Tauri/src-tauri/src/lan_nearby_commands.rs](../app/Xianpu.Tauri/src-tauri/src/lan_nearby_commands.rs) | **1,038** | 940 | 98 | 35.7 KB | P2 | 近场传输 Tauri 命令与收件提交/错误处理桥接层，可随 `lan_nearby` 一起梳理 |
| 17 | [crates/audio/src/lib.rs](../crates/audio/src/lib.rs) | **1,030** | 621 | 409 | 40.5 KB | 暂观察 | 生产代码仅 621 行，结构紧凑，仅需考虑把测试挪到 `tests/` |
| 18 | [app/Xianpu.Tauri/src/tab.ts](../app/Xianpu.Tauri/src/tab.ts) | **996** | 996 | 0 | 49.2 KB | 暂观察 | 六线谱 Canvas 绘制与命中测试核心，内聚度高 |
| 19 | [app/Xianpu.Tauri/src/style.css](../app/Xianpu.Tauri/src/style.css) | **972** | 972 | 0 | 51.5 KB | P2 | 全局样式单文件，按 `compose / practice / studio / dialog` 分层拆分可减少选择器互相打架 |
| 20 | [app/Xianpu.Tauri/src/components/paper-editor.tsx](../app/Xianpu.Tauri/src/components/paper-editor.tsx) | **960** | 960 | 0 | 60.6 KB | P2 | 谱面原位改词、拖放和弦、指法辅助与右键菜单耦合 |
| 21 | [crates/library/src/lib.rs](../crates/library/src/lib.rs) | **922** | 887 | 35 | 34.9 KB | 暂观察 | 已合理拆出 13 个子模块，主文件体量健康 |
| 22 | [app/Xianpu.Tauri/src/components/settings-panel.tsx](../app/Xianpu.Tauri/src/components/settings-panel.tsx) | **908** | 908 | 0 | 49.3 KB | P2 | 存储路径、快照备份、音色槽、外观、更新 5 组设置卡片合在单文件 |

---

## 一、P0 级：5 个「核心巨无霸」拆分方案（最高投入产出比）

这 5 个文件均超过 **1,550 行**，且属于高频演进的核心业务路径——每次改需求都必须通读上千行上下文，极易引入回归（例如此前练琴页样式打架、BPM 状态分散等问题都与此直接相关）。

### 1. `app/Xianpu.Tauri/src-tauri/src/lan_nearby.rs`（3,145 行 / 2,523 生产行）

- **现状与痛点**：全库最大单文件，体积超过 114 KB，把 6 层完全不同的职责全部塞在一起：
  - `L71–L190`：公开协议数据结构（`PayloadKind` / `BatchOffer` / `NearbyStatus` 等）
  - `L191–L505`：内部会话状态机（`Phase` / `Session` / `Progress`）
  - `L506–L1029`：`NearbyTransfer` 对外生命周期控制器
  - `L1030–L1281`：`EncryptedStream` TLS 加密流 + 二进制帧编解码（`write_frame` / `try_read_frame` / `keepalive`）
  - `L1282–L1951`：配对、V1 直传兼容 + V2 发送端多批次循环（`sender_v2_loop` / `sender_v2_run_batch` / `sender_v2_send_item`）
  - `L1952–L2524`：V1/V2 接收端多批次循环与校验（`receive_v1` / `receive_v2_loop` / `receive_v2_handle_batch` / `receive_v2_item`）
  - `L2525–L3145`：622 行内联测试
- **推荐拆分结构（转为目录模块 `lan_nearby/`）**：
  ```text
  src-tauri/src/lan_nearby/
  ├── mod.rs           # 公开 API、NearbyTransfer 门面与模块 re-export（~350 行）
  ├── types.rs         # 协议 DTO、PayloadKind、BatchOffer、NearbyStatus、Wire*（~220 行）
  ├── session.rs       # Phase / Session 状态机与进度统计（~350 行）
  ├── wire.rs          # EncryptedStream、配对码、TLS 帧读写与 keepalive（~320 行）
  ├── sender.rs        # dial/probe、V1 兼容发送、V2 批量发送循环（~520 行）
  ├── receiver.rs      # listen、V1 兼容接收、V2 批量接收与防篡改校验（~550 行）
  └── tests.rs         # 原 L2525–L3145 全部测试（622 行）
  ```
- **预期收益**：
  - 外部 `lan_nearby_commands.rs` **零破坏性变更**（`mod.rs` 原样 re-export）；
  - 排查“传输帧超时”直接看 `wire.rs`，排查“接收确认异常”直接看 `receiver.rs`，单文件缩至 **300–550 行**，大幅降低协议安全审计与并发排查成本。

---

### 2. `app/Xianpu.Tauri/src/app.tsx`（1,790 行）

- **现状与痛点**：
  - 全应用唯一入口组件，既当状态容器又当布局组装器：顶部有 **30+ 个 `useState` / `useRef`**，底部 JSX 里直接内联挂载了 `LegacyMigrationDialog`、`paperTabDelete` 确认框、`clipboardShare` 确认框、`TabWorkbench`、5 合 1 的 `StudioDialog` 抽屉（调音/设置/分享/和声/AI）、`CommandPalette`、`ShortcutsDialog`、`NearbyIncomingPrompt` 等十余个二级视图；
  - 任何局部弹窗状态变化（如打开分享、切剪贴板提示、改撤销标签）都会触发整个 `App()` 重新执行与所有子 props 重新构造。
- **推荐拆分结构**：
  1. 抽取 **`hooks/use-clipboard-share.ts`**（剪贴板分享口令轮询 + `ClipboardShareDialog`，立减 ~140 行）；
  2. 抽取 **`hooks/use-score-mutations.ts`**（`perform` / `mutateState` / `mutate` / `history` / `historyLabels` / `saveScoreHeader` / `syncBackingBaseBpm` 事务与撤销标签层，立减 ~220 行）；
  3. 抽取 **`components/studio-drawers.tsx`**（收纳 `drawer` 五合一弹窗 + `paperTabDelete` + `transposeOpen` + `addingChord` + `TabWorkbench` 等叠加层，立减 ~360 行）；
  4. 抽取 **`components/studio-welcome.tsx`**（空曲库欢迎页吉他指板 SVG 卡片，立减 ~45 行）。
- **预期收益**：
  - `app.tsx` 从 **1,790 行瘦身至 ~650–800 行**，成为清晰的高层编排壳；
  - 弹窗开关与剪贴板轮询隔离进独立组件/Hook，减少主工作区无关重渲染。

---

### 3. `app/Xianpu.Tauri/src/components/tab-editor.tsx`（1,618 行 / 98.3 KB）

- **现状与痛点**：
  - 全前端体积最大的组件（近 100 KB），单个 `TabEditor` 函数横跨 1,550 行，混合了 5 个高度独立的子系统：
    1. **顶栏与试听状态机**（BPM / 速度百分比 / 音色 / 预备拍 / A–B 循环 / `update_tab_editor_loop` 热更新）；
    2. **Canvas 谱面预览与点选/拖选循环**（`staffRows` / `hitTabStaff` / `selectStaffCell`）；
    3. **六弦品位格子键盘录入状态机**（两位数品位合并 `recentDigit`、击勾滑装饰音 `armedConnection`、`moveGridCell`、和弦标记、节奏时值）；
    4. **小节块复制/插入工具条**（`blockOpen` / `blockPicks` / `copiedBlock`）；
    5. **右侧 3 组 Inspector 面板 + 谱段设置 + ASCII/GP 片段导入 + 删除/裁剪确认弹窗**（约 650 行纯表单 JSX）。
- **推荐拆分结构**：
  ```text
  src/components/tab-editor/
  ├── index.tsx                 # TabEditor 主容器与核心选择态（~450 行）
  ├── use-tab-preview.ts        # 试听启停、轮询、预备拍与循环热更新 Hook（~200 行）
  ├── tab-staff-preview.tsx     # Canvas 六线谱行渲染与 Shift/点击选小节（~180 行）
  ├── tab-toolbar.tsx           # 顶栏谱段、试听速度、A–B 循环与小节块条（~220 行）
  ├── tab-inspector.tsx         # 右侧 音符 / 节奏 / 小节 3 个属性面板 + ASCII/片段导入（~420 行）
  └── tab-section-settings.tsx  # 谱段设置表单与确认弹窗（~150 行）
  ```
- **预期收益**：
  - 每次调整右侧属性面板 UI 或顶栏按钮布局时，不再冒着误碰键盘录入状态机的风险；
  - 顺带为此前评审中提出的 **A-3 工具栏瘦身**铺平道路。

---

### 4. `app/Xianpu.Tauri/src-tauri/src/lib.rs`（1,662 行）

- **现状与痛点**：
  - 作为 Tauri 入口文件，直接平铺了 **55+ 个 `#[tauri::command]`**，横跨曲谱编辑、乐理和弦、伴奏绑定/设置、曲库管理、旧版迁移、真歌库、每日练功、收集本、快照备份、分享解码等 8 个领域，外加 200+ 行测试；
  - 新增或修改任何 IPC 命令都要在 1,662 行文件中上下翻找命令定义与 `generate_handler![]` 注册表。
- **推荐拆分结构（按领域拆成 `commands/` 子模块）**：
  ```text
  src-tauri/src/
  ├── lib.rs                    # App 构建、状态注册、generate_handler! 总清单（~220 行）
  └── commands/
      ├── mod.rs                # 公共 helper（activate、upload、validate_playable_backing）
      ├── score.rs              # 曲谱 CRUD、和弦/歌词/六线谱编辑、移调、历史、导出（~380 行）
      ├── library.rs            # 搜索、分类、收藏、曲单、备份快照、媒体清理（~300 行）
      ├── backing_bind.rs       # attach/detach_backing、bind_deck_track、save_practice_settings（~200 行）
      ├── theory.rs             # 乐理和弦指法、真歌库、练功进度、收集本（~220 行）
      └── migration_share.rs    # 旧库探测与迁移、share v1/v2 解码（~180 行）
  ```
- **预期收益**：
  - **纯模块搬家，零协议变更**（前端 `invoke` 命令名与参数签名 100% 不变）；
  - 每次仅修改某个子域命令时，增量编译和代码评审范围大幅收窄。

---

### 5. `app/Xianpu.Tauri/src/components/backing.tsx`（1,571 行 / 77.4 KB）

- **现状与痛点**：
  - 经过本次双行重构与 60 FPS 插值后，`Backing` 单组件已达 1,571 行，同时承担：
    1. 底层播控状态机（generation 竞态保护、`startPlayback`、60 FPS `rAF` + IPC 锚点、Android 后台暂停监听、快捷键监听）；
    2. 分段练习（`practiceSegments`）读写与恢复；
    3. 5 个独立的 Popover 面板表单（速度面板、分段与精确循环面板、联动面板、声音面板、对齐面板）；
    4. 桌面双行 Dock 与 Android 底部抽屉两套完整 UI 树。
- **推荐拆分结构**：
  ```text
  src/components/backing/
  ├── index.tsx                 # Backing 桌面双行与 Android 底部布局组装（~380 行）
  ├── backing-progress.tsx      # Progress 进度条与拖拽防抖提交（~120 行）
  ├── backing-panels.tsx        # 速度、分段/精确循环、联动、对齐 4 个 Popover 内容组件（~420 行）
  ├── use-backing-transport.ts  # 播控状态机、rAF 60 FPS 时钟、A–B 循环与快捷键 Hook（~480 行）
  └── backing-utils.ts          # formatTime、seekableTime、initialMeter、rememberedCueByScore（~80 行）
  ```
- **预期收益**：
  - 把“音频时钟/竞态控制”与“Popover 表单 UI”彻底解耦；
  - 后续继续打磨桌面或 Android 练琴面板时，不会误触播放代际（generation）与时钟同步逻辑。

---

## 二、P1 级：高内聚拆分候选（1,000–1,670 行，第二梯队）

| 文件 | 行数 | 当前混装职责 | 推荐拆分切口 |
| --- | ---: | --- | --- |
| [src-tauri/src/backing.rs](../app/Xianpu.Tauri/src-tauri/src/backing.rs) | 1,671（含 445 测试） | 和弦试听、独立节拍器、六线谱试听、伴奏播控+引导缓存、测试 | 拆为 `backing/` 目录：`mod.rs`（状态与伴奏命令）、`guide_cache.rs`（引导缓存与延迟合成）、`metronome.rs`、`tab_preview.rs`、`audition.rs`、`tests.rs` |
| [crates/score/src/lyric_edit.rs](../crates/score/src/lyric_edit.rs) | 1,380 | 890 行 `impl Score`（插入/拆行/段落/叠行/引用折叠）+ UTF-16 字符对齐算法 | 拆为 `lyric_edit/`：`mod.rs`（类型与分发）、`parts.rs`（段落编排/折叠）、`stacked.rs`（叠行歌词）、`align.rs`（UTF-16 偏移与 `align_alternate_lyric`） |
| [crates/audio/src/soundfont.rs](../crates/audio/src/soundfont.rs) | 1,256（含 308 测试） | SF2 二进制结构校验（140 行）、K-weighted 响度校准（170 行）、MIDI 通道合成（450 行） | 拆出 `soundfont/validate.rs`（SF2 校验）与 `soundfont/calibrate.rs`（BS.1770 响度校准），主文件聚焦 `render_tab` 合成引擎 |
| [components/theory-studio.tsx](../app/Xianpu.Tauri/src/components/theory-studio.tsx) | 1,254 | 指板视图、和弦解剖、课程、伴奏律动、和弦试听调度全在父组件 | 抽取 `use-theory-audition.ts`（和弦/音阶/三和弦试听）与独立 Tab 子视图组件，父组件仅保留跨面板共享状态 |
| [components/theory-drill.tsx](../app/Xianpu.Tauri/src/components/theory-drill.tsx) | 1,150 | Web Audio 实时看门狗调度循环（`queueUntil`/`at`/`launchStation` ~400 行）+ UI | 抽出 `hooks/use-drill-engine.ts` 将纯音频调度引擎与 React 展示层解耦，便于独立测试定时精度 |
| [components/nearby-foreground.tsx](../app/Xianpu.Tauri/src/components/nearby-foreground.tsx) | 1,139 | Context 生命周期、设备发现/前后台切换 + 配对/收件确认弹窗 UI | 拆为 `nearby-context.tsx`（状态与生命周期）+ `nearby-incoming-dialog.tsx`（弹窗 UI） |

---

## 三、P2 级与观察区（可顺手拆，不必专门立项）

### 1. 前端样式与中型编辑组件（800–1,000 行）
- **[style.css](../app/Xianpu.Tauri/src/style.css)（972 行）**：此前刚踩过 `#backing button[data-variant=outline]` ID 选择器覆盖练琴按钮激活态的坑；建议按功能域拆为 `styles/tokens.css`、`styles/compose.css`、`styles/practice-dock.css`、`styles/dialogs.css`，由 `style.css` 统一 `@import`，大幅降低跨页面选择器误伤概率。
- **[paper-editor.tsx](../app/Xianpu.Tauri/src/components/paper-editor.tsx)（960 行）**：可抽出 `chord-voicing-popover.tsx`（指法候选弹窗与小和弦图组件）约 280 行。
- **[settings-panel.tsx](../app/Xianpu.Tauri/src/components/settings-panel.tsx)（908 行）**：可按 4 个设置卡片（存储/备份/音色/常规与更新）拆成子组件，改动互不干扰。
- **[crates/score/src/tab.rs](../crates/score/src/tab.rs)（1,210 行）**：已有 `tab/{ascii,block,expression,playback}.rs` 良好结构，后续只需在新增编辑命令时顺手把 `TabEdit` 执行体拆进 `tab/edit.rs` 即可。

### 2. 超大测试总集（仅影响研发定位效率，不影响运行时）
- **[crates/library/tests/storage.rs](../crates/library/tests/storage.rs)（2,059 行）**：可按领域拆成 `tests/storage_edits.rs`、`tests/storage_backup.rs`、`tests/storage_legacy.rs`、`tests/storage_search.rs`（Cargo 自动并发运行多个集成测试二进制，反而能略微加快 `cargo test`）。
- **[app/Xianpu.Tauri/tests/suite.ts](../app/Xianpu.Tauri/tests/suite.ts)（1,824 行）**：当前已把 `ear-trainer.ts`、`pitch.ts`、`practice-recipes.ts` 等拆出为独立测试模块，可继续把 `suite.ts` 尾部新增的 `backing-tempo / playhead-scroll / command-queue` 拆成 `tests/practice-ux.ts` 以免主测试文件无限膨胀。

### 3. 建议「暂不拆分」的观察区文件
- **[tab.ts](../app/Xianpu.Tauri/src/tab.ts)（996 行）** 与 **[score.ts](../app/Xianpu.Tauri/src/score.ts)（914 行）**：属于高度内聚的 Canvas 排版与绘制内核，被预览、PNG 导出、A4 PDF 复用，强行拆分会增加大量跨文件参数透传；
- **[crates/audio/src/lib.rs](../crates/audio/src/lib.rs)（1,030 行，生产仅 621 行）** 与 **[crates/library/src/lib.rs](../crates/library/src/lib.rs)（922 行）**：生产体量适中且子模块划分已经清晰；
- **[docs/styles.css](../docs/styles.css)（1,690 行）** 与 **[docs/app.js](../docs/app.js)（830 行）**：静态官网文件改动频次低，无需为拆而拆。

---

## 四、推荐分批拆分路线图（零行为变更原则）

所有重构均遵循**「纯结构重组、外部接口不变、每批独立跑全量测试与 Clippy/构建」**，避免大拆大合引入回归：

1. **Refactor 1（前端高频编辑/练琴减负，收益最快）** — **✅ 阶段 1 已落地并通过单测与构建（2026-12-22）**：
   - `backing.tsx`（1,571 → 1,329 行，已拆出 `backing/backing-utils.ts` 38 行、`backing/backing-progress.tsx` 70 行、`backing/backing-panels.tsx` 430 行，保留公共导出路径不变；后续可按需继续抽离 `use-backing-transport.ts` 进一步瘦身主壳）
   - `app.tsx`（1,790 → 1,612 行，已拆出 `hooks/use-clipboard-share.ts` 82 行、`components/clipboard-share-dialog.tsx` 52 行、`components/studio-welcome.tsx` 49 行、`components/studio-drawer-dialog.tsx` 217 行；后续可按需继续抽离 `use-score-mutations.ts`）
   - `style.css`（972 → 579 行，已按层叠顺序拆出 `styles/score-paper.css` 162 行、`styles/practice-dock.css` 137 行、`styles/dialogs.css` 92 行，在 `main.tsx` 中严格保序引入）
2. **Refactor 2（六线谱工作台与 Rust 命令入口整理）** — **✅ 已落地并通过全量前端构建/单测、Rust Clippy 与工作区测试（2026-12-22）**：
   - `tab-editor.tsx`（1,618 → 1,082 行主壳，拆出 `tab-editor/tab-editor-utils.tsx` 55 行、`tab-toolbar.tsx` 150 行、`tab-block-bar.tsx` 58 行、`tab-section-settings.tsx` 130 行、`tab-staff-preview.tsx` 158 行、`tab-context-menu.tsx` 139 行、`tab-inspector.tsx` 384 行，保留外部导出路径不变）
   - `src-tauri/src/lib.rs`（1,662 → 261 行入口 + `commands/mod.rs` 201 行、`score.rs` 693 行、`library.rs` 251 行、`backing_bind.rs` 177 行、`theory.rs` 237 行、`migration_share.rs` 152 行，同时在根模块保留 Android/桌面跨模块 re-export，IPC 命令名与签名零变更）
   - `src-tauri/src/backing.rs`（1,671 → `backing/mod.rs` 612 行 + `guide_cache.rs` 339 行、`audition.rs` 166 行、`metronome.rs` 150 行、`tab_preview.rs` 216 行、`tests.rs` 574 行）
3. **Refactor 3（巨无霸传输协议与近场前端模块拆分）** — **✅ 核心项已落地并通过全量前端构建/单测、Rust Clippy 与工作区测试（2026-12-22）**：
   - `src-tauri/src/lan_nearby.rs`（3,145 行 → `lan_nearby/` 7 个子模块：`mod.rs` 596 行、`types.rs` 123 行、`session.rs` 322 行、`wire.rs` 411 行、`sender.rs` 500 行、`receiver.rs` 653 行、`tests.rs` 631 行，公开 API 与 TLS v1/v2 协议零变更）
   - `nearby-foreground.tsx`（1,139 行 → 4 行兼容导出壳 + `nearby/` 5 个子模块：`nearby-context.tsx` 315 行、`transfer-details.tsx` 59 行、`nearby-incoming-prompt.tsx` 267 行、`paired-sender-picker.tsx` 302 行、`nearby-transfer-surface.tsx` 239 行）
   - 后续按需跟进（二梯队）：`lyric_edit.rs` / `soundfont.rs` / `theory-drill.tsx` / `theory-studio.tsx`

---

*记录日期：2026-12-22｜扫描基线：`release` 分支 `51bd0c1`*
