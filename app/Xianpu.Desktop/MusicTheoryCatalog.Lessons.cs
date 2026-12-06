namespace Xianpu.Desktop;

public static partial class MusicTheoryCatalog
{
    public static string GetLessonTierLabel(TheoryLessonTier tier) => tier switch
    {
        TheoryLessonTier.Beginner => "🌱 初级 · 零基础入门",
        TheoryLessonTier.Intermediate => "🎸 中级 · 弹唱进阶与扒歌",
        TheoryLessonTier.Advanced => "🔥 进阶 · 指板贯通与即兴",
        TheoryLessonTier.Master => "⚡ 高级 · 编曲离调与速弹",
        _ => "全部课程"
    };

    public static string GetLessonTierShortLabel(TheoryLessonTier tier) => tier switch
    {
        TheoryLessonTier.Beginner => "🌱 初级",
        TheoryLessonTier.Intermediate => "🎸 中级",
        TheoryLessonTier.Advanced => "🔥 进阶",
        TheoryLessonTier.Master => "⚡ 高级",
        _ => "全部"
    };

    private static List<TheoryLesson> BuildLessons() =>
    [
        // ═══════════════════════════════════════════════════════════════════════════
        // 🌱 第一阶 · 初级（零基础上手 · 01–07 课）
        // ═══════════════════════════════════════════════════════════════════════════
        new("b1_01_strings_notes", "🌱 初级 · 琴弦、看谱与品格规律", "01",
            "认识你的 6 根弦，以及 1234567 和 CDEFGAB",
            "从最粗到最细认清 6 根空弦音，彻底分清简谱数字与字母音名的关系",
            [
                new("6 根弦怎么数？口诀秒记标准空弦音 EADGBE",
                    "抱起吉他低头看：离你下巴最近、最粗的那根是『6 弦』，最细、离地面最近的是『1 弦』。\n不按任何品格直接拨响叫「空弦音」，标准调弦从粗到细（6→1 弦）依次是：E - A - D - G - B - E。记口诀：『六弦粗 E 一弦细 E，中间顺记 A-D-G-B』！现在只看上方指板最左侧发亮的 6 个 0 品空弦圆点，逐个点一点听听高低音变化。",
                    0, "major", false, "", false,
                    KeyFormula: "6→1 弦标准空弦音：6E（最粗低音） · 5A · 4D · 3G · 2B · 1e（最细高音）",
                    PreferredLabelMode: FretboardLabelMode.NoteName,
                    Overlay: new(
                        MinVisibleFret: 0,
                        MaxVisibleFret: 0,
                        HideOutOfFocusNotes: true,
                        ArrowsMatchAnyTonic: true,
                        BannerHint: "👀 聚焦 0 品空弦：从下往上 6E → 1e 逐弦点按试听")),

                new("简谱 1234567 和字母 CDEFGAB 到底是什么关系？",
                    "很多新手一听乐理就发懵，其实就两套名字：\n• 字母 C D E F G A B 是『音名（绝对身高）』——就像米尺刻度，在琴上位置永远固定；\n• 简谱 1 2 3 4 5 6 7（嘴里唱 Do Re Mi Fa Sol La Si）是『唱名（相对角色）』。\n在最常用的 C 大调里，1=C、2=D、3=E、4=F、5=G、6=A、7=B 一一对应！看看上方只亮出来的 5 弦：从 3 品 C 开始往右走，刚好就是一路爬升的 1-2-3-4-5-6-7-1！",
                    0, "major", false, "", false,
                    KeyFormula: "C 大调对照：1=C(Do) · 2=D(Re) · 3=E(Mi) · 4=F(Fa) · 5=G(Sol) · 6=A(La) · 7=B(Si)",
                    PreferredLabelMode: FretboardLabelMode.NoteName,
                    Overlay: new(
                        VisibleStrings: [1],
                        MinVisibleFret: 3,
                        MaxVisibleFret: 15,
                        HideOutOfFocusNotes: true,
                        BannerHint: "👀 聚焦 5 弦 3–15 品：沿着一根弦直观看到 C→D→E→F→G→A→B→C")),

                new("顺着同一根弦往琴身推，音高一步步变高",
                    "把指板当成 6 条并排的钢琴键：左手手指按得越靠近音孔/琴身（品数越大），有效弦长越短、声音越尖细高亢；越靠近琴头（品数越小），声音越低沉厚实。\n每次弹琴前先用顶栏「🎚 调音器」把 6 根空弦拧准，再做下面的 10 秒指板小闯关！",
                    0, "major", false, "", false,
                    KeyFormula: "指板方向铁律：往琴身（右）= 音变高 · 往琴头（左）= 音变低 · 每次练琴前先调准 EADGBE",
                    PreferredLabelMode: FretboardLabelMode.NoteName,
                    Overlay: new(
                        VisibleStrings: [1],
                        MinVisibleFret: 0,
                        MaxVisibleFret: 12,
                        Arrows:
                        [
                            new(1, 0, 1, 3, "越往右音越高 →", "#2F6B48", Curved: true)
                        ],
                        HideOutOfFocusNotes: true,
                        ArrowsMatchAnyTonic: true,
                        BannerHint: "🎯 聚焦 5 弦：从空弦 A(0品) 往右找到 3 品 C"),
                    Quiz: new("🎯 随堂闯关：请在上方指板的「5 弦（从下数第 2 根弦）」上，点击找出 C 调主音『C（3 品）』！",
                        TargetPitchClass: 0, RequiredStringIdx: 1, MinFret: 2, MaxFret: 4,
                        SuccessMessage: "第一步太稳了！5 弦 3 品就是开放 C 和弦的根音 C（Do）！"))
            ],
            Tier: TheoryLessonTier.Beginner,
            Glossary:
            [
                new("标准调弦", "Standard Tuning", "从 6 弦到 1 弦调为 E-A-D-G-B-E，覆盖 90% 以上流行与民谣曲谱。"),
                new("音名", "Pitch Name", "C D E F G A B 这七个固定字母名字，对应琴颈上固定的绝对音高。"),
                new("唱名 / 首调", "Solfege / Movable Do", "嘴里唱的 1234567（Do Re Mi...），代表每个音在当前调里的相对角色。"),
                new("空弦音", "Open String", "左手不按任何品格（记为 0 品）时，右手直接拨响琴弦发出的基准音。")
            ],
            OpenTunerPortal: true),

        new("b1_02_read_tab_chord", "🌱 初级 · 琴弦、看谱与品格规律", "02",
            "3 分钟看懂六线谱（TAB）、和弦图与基本拍子",
            "搞懂六线谱数字、和弦图 × / ○ 符号以及 4/4、3/4、6/8 拍律动感觉",
            [
                new("六线谱（TAB）：低头看琴的“实景地图”",
                    "六线谱有 6 条横线，对应吉他的 6 根弦——千万别看反：**最上面那条线是 1 弦（最细高音），最下面那条线是 6 弦（最粗低音）**，刚好就是你抱琴低头往下看指板的视角！\n线上的数字代表「左手按第几品」：`0` 表示空弦不按，`3` 表示按第 3 品；几根弦的数字竖着排成一列，表示同时拨响或扫弦！",
                    0, "major", false, "", false, HighlightChord: "C",
                    KeyFormula: "六线谱速读：最上=1弦细 · 最下=6弦粗 · 数字=品格号 · 0=空弦 · 竖排对齐=同时弹响",
                    PreferredLabelMode: FretboardLabelMode.NoteName,
                    Overlay: new(
                        MinVisibleFret: 0,
                        MaxVisibleFret: 3,
                        HideOutOfFocusNotes: true,
                        BannerHint: "👀 0–3 品开放区：上方高亮的正是标准 C 和弦 (x-3-2-0-1-0)")),

                new("和弦图（Chord Diagram）：× 不弹、○ 空弦、数字是手指",
                    "看弦笺曲谱上方的和弦小方格时：\n• 竖线从左到右依次是 6 弦 → 1 弦；横格从上到下是第 1 品、2 品、3 品；\n• 顶部的 **`×`** 表示这根弦哑音不弹，**`○`** 表示弹空弦；\n• 圆点里的数字 `1/2/3/4` 代表左手『食/中/无名/小指』，横跨多弦的长条叫大横按！\n点击下方对比按钮，看上方指板如何实时切换 C / G / Am / Em 四大入门和弦。",
                    0, "major", false, "", false, HighlightChord: "C",
                    KeyFormula: "和弦图速读：左6右1 · ×不弹 · ○空弦 · 手指 1食 2中 3无名 4小指",
                    PreferredLabelMode: FretboardLabelMode.NoteName,
                    CompareItems:
                    [
                        new("C 和弦 (x32010)", "6弦标 × 不弹，5弦3品、4弦2品、3弦空弦、2弦1品、1弦空弦", ChordSymbol: "C"),
                        new("Am 和弦 (x02210)", "5弦空弦起，温暖忧伤的入门神和弦", ChordSymbol: "Am"),
                        new("Em 和弦 (022000)", "只需要 2 根手指按 5/4 弦 2 品，全 6 弦都能扫！", ChordSymbol: "Em"),
                        new("G 和弦 (320003)", "饱满明亮的 6 弦根音开放大三和弦", ChordSymbol: "G")
                    ],
                    Overlay: new(
                        MinVisibleFret: 0,
                        MaxVisibleFret: 3,
                        HideOutOfFocusNotes: true,
                        BannerHint: "👀 切换 C / Am / Em / G：对比指板亮起的品格与开放空弦")),

                new("看懂常见拍号：4/4、3/4 与 6/8 拍",
                    "谱子开头像分数的符号叫『拍号』，下面数字决定几分音符为一拍，上面数字决定每小节数几拍：\n• **4/4 拍（强-弱-次强-弱）**：90% 流行歌与民谣都是它，心里默数『1-2-3-4』；\n• **3/4 拍（强-弱-弱）**：圆舞曲/华尔兹摇曳感，数『1-2-3』；\n• **6/8 拍（强-弱-弱-次强-弱-弱）**：抒情慢摇滚摇摆感（如《成都》《寂寞的季节》），数『1-2-3-4-5-6』！",
                    0, "major", false, "", false, HighlightChord: "Em",
                    KeyFormula: "拍号口诀：4/4 = 咚哒次哒（最常见） · 3/4 = 咚哒哒（华尔兹） · 6/8 = 咚哒哒次哒哒（抒情摇摆）",
                    PreferredLabelMode: FretboardLabelMode.NoteName,
                    Overlay: new(
                        MinVisibleFret: 0,
                        MaxVisibleFret: 3,
                        HideOutOfFocusNotes: true,
                        BannerHint: "🎯 0–3 品开放区：观察 Em 和弦的 4 弦 2 品音"),
                    Quiz: new("🎯 随堂闯关：Em 和弦六线谱记作 0-2-2-0-0-0。请看上方指板，点击找出「4 弦 2 品」的音（E）！",
                        TargetPitchClass: 4, RequiredStringIdx: 2, MinFret: 1, MaxFret: 3,
                        SuccessMessage: "看谱秒懂！4 弦 2 品正是高八度 E——以后看到六线谱数字，一眼就能对应到指板位置！"))
            ],
            Tier: TheoryLessonTier.Beginner,
            Glossary:
            [
                new("六线谱", "Tablature / TAB", "用 6 条横线代表吉他 6 根弦、用数字直接标出品格的吉他专用谱。"),
                new("和弦图", "Chord Diagram", "用格子直观画出左手按弦位置、手指编号以及 ×(不弹) / ○(空弦) 的示意图。"),
                new("拍号", "Time Signature", "标在谱首的分数（如 4/4、3/4、6/8），规定每小节有几拍以及强弱律动。"),
                new("小节与速度", "Bar & BPM", "用竖线隔开的节奏单元叫小节；BPM 表示每分钟打几拍，越大曲子越快。")
            ],
            PracticeChordSymbol: "C"),

        new("u1_01_semitones", "🌱 初级 · 琴弦、看谱与品格规律", "03",
            "为什么只有 E-F 和 B-C 挨在一起？",
            "理解半音=1品、全音=2品与自然大调全半音骨架，彻底告别死记硬背",
            [
                new("相邻 1 品永远相差半音，12 品回到高八度",
                    "吉他是最直观的半音阶乐器：顺着同一根弦往琴身每挪 1 品，就升高最小单位『1 个半音』；隔着 1 品跨 2 格叫『1 个全音』。\n走到第 12 品（有双圆点标记的品格）刚好循环满 12 个半音，回到高八度的同名音！看上方只亮出来的 6 弦，顺着弧线标尺一目了然。",
                    0, "major", false, "", false,
                    KeyFormula: "1 品 = 1 个半音（Semitone） · 2 品 = 1 个全音（Whole Tone） · 12 品 = 高八度完整循环",
                    PreferredLabelMode: FretboardLabelMode.NoteName,
                    Overlay: new(
                        VisibleStrings: [0],
                        MinVisibleFret: 0,
                        MaxVisibleFret: 12,
                        Arrows:
                        [
                            new(0, 0, 0, 1, "半音 1品", "#EA580C", Curved: true),
                            new(0, 1, 0, 3, "全音 2品", "#2F6B48", Curved: true),
                            new(0, 3, 0, 5, "全音 2品", "#2F6B48", Curved: true),
                            new(0, 7, 0, 8, "半音 1品", "#EA580C", Curved: true)
                        ],
                        HideOutOfFocusNotes: true,
                        ArrowsMatchAnyTonic: true,
                        BannerHint: "👀 聚焦 6 弦 0–12 品：橙弧 = 半音(1品)，绿弧 = 全音(2品)")),

                new("为什么只有 E-F 与 B-C 紧挨不隔品？",
                    "在 7 个自然音 C D E F G A B 里，绝大多数相邻字母中间都夹着一个黑键（相差 2 品全音），唯独 **『3-4（E 与 F）』** 和 **『7-1（B 与 C）』** 天生挨在一起只差 1 品！\n这就是自然大调大名鼎鼎的 **『全 - 全 - 半 - 全 - 全 - 全 - 半』** 基因骨架——无论从哪颗音起步按这个步距走，弹出来的永远是明亮的 Do Re Mi Fa Sol La Si Do！",
                    0, "major", false, "", false,
                    KeyFormula: "口诀：『3-4（E-F）、7-1（B-C）肩并肩只差 1 品，其余相邻自然音统统隔 1 品（差 2 品）』",
                    PreferredLabelMode: FretboardLabelMode.NoteName,
                    CompareItems:
                    [
                        new("C → D（全音 · 隔 2 品）", "5弦3品 C 到 5品 D 中间夹着 C#/Db，听感舒展稳健", TonicPitch: 0, ScaleId: "major"),
                        new("E → F（半音 · 紧挨 1 品）", "6弦空弦 E 到 1品 F 紧贴无空隙，半音上行极具趋近感", ChordSymbol: "Fmaj7")
                    ],
                    Overlay: new(
                        VisibleStrings: [0],
                        MinVisibleFret: 0,
                        MaxVisibleFret: 12,
                        Arrows:
                        [
                            new(0, 0, 0, 1, "E-F 半音!", "#EA580C", Curved: true),
                            new(0, 7, 0, 8, "B-C 半音!", "#EA580C", Curved: true)
                        ],
                        HideOutOfFocusNotes: true,
                        ArrowsMatchAnyTonic: true,
                        BannerHint: "👀 记住 6 弦两处橙色紧挨半音：0→1(E-F) 与 7→8(B-C)")),

                new("顺着 6 弦从 0 品推到 12 品实战",
                    "现在你自己就能推完一整根 6 弦：空弦 0 品是 E → 紧挨 1 品就是 F → 隔品 3 品 G → 5 品 A → 7 品 B → 紧挨 8 品 C → 10 品 D → 12 品回到高八度 E！\n不必死背，记住这串『0-1-3-5-7-8-10-12』，马上在下面点一下 6 弦 F 音通关。",
                    0, "major", false, "", false,
                    KeyFormula: "6 弦自然音品位链：0(E) - 1(F) - 3(G) - 5(A) - 7(B) - 8(C) - 10(D) - 12(E)",
                    PreferredLabelMode: FretboardLabelMode.NoteName,
                    Overlay: new(
                        VisibleStrings: [0],
                        MinVisibleFret: 0,
                        MaxVisibleFret: 12,
                        Arrows:
                        [
                            new(0, 0, 0, 1, "E→F (+1)", "#EA580C", Curved: true),
                            new(0, 7, 0, 8, "B→C (+1)", "#EA580C", Curved: true)
                        ],
                        HideOutOfFocusNotes: true,
                        ArrowsMatchAnyTonic: true,
                        BannerHint: "🎯 聚焦 6 弦：利用 E-F 紧挨规律点出 6 弦 1 品 F"),
                    Quiz: new("🎯 随堂闯关：根据『E-F 天生半音紧挨』规律，请在上方指板的「6 弦（最下方粗弦）」上点击找出 F 音！",
                        TargetPitchClass: 5, RequiredStringIdx: 0, MaxFret: 13,
                        SuccessMessage: "太稳了！6 弦 1 品（或 13 品）就是 F 音——大横按 F 和弦的根音正是从这儿来的！"))
            ],
            PracticeDrillId: "u1_spider_1234",
            Tier: TheoryLessonTier.Beginner,
            Glossary:
            [
                new("十二平均律", "12-Tone Equal Temperament", "把一个八度均匀切成 12 个等距半音的现代定音体系，吉他每 1 品就是 1 个半音。"),
                new("半音 / 全音", "Semitone / Whole Tone", "吉他上相邻 1 品叫半音（最小音距），隔 1 品跨 2 格叫全音。"),
                new("自然音与八度", "Natural Notes / Octave", "不带升降号的 CDEFGAB 七音；升高 12 个半音回到同名更高音叫高八度。"),
                new("自然大调音阶", "Major Scale", "严格按「全-全-半-全-全-全-半」排列的七声音阶，听感明亮阳光。")
            ]),

        new("u1_02_landmarks", "🌱 初级 · 琴弦、看谱与品格规律", "04",
            "不背 102 格！把 3/5/7/12 品圆点当“地铁站”",
            "借琴颈珍珠品标（3/5/7/8/10品）一秒锁定 6/5 弦根音与升降号",
            [
                new("6 弦地铁站路标：3G · 5A · 7B · 8C · 10D",
                    "千万别傻傻背整张 102 格指板！职业乐手 90% 的大横按、扫弦根音与定调都只需要认清最粗的『6 弦』和『5 弦』。\n借琴颈上自带的 3 / 5 / 7 品圆点当“地铁站”记住 6 弦：3 品 G、5 品 A、7 品 B，紧挨 7 品的 8 品是 C，10 品是 D！",
                    0, "major", false, "", false, HighlightChord: "G",
                    KeyFormula: "6 弦路标口诀：『三 G 五 A 七是 B，八品紧挨就是 C，十品 D 来十二 E』",
                    PreferredLabelMode: FretboardLabelMode.NoteName,
                    Overlay: new(
                        VisibleStrings: [0],
                        MinVisibleFret: 0,
                        MaxVisibleFret: 12,
                        HideOutOfFocusNotes: true,
                        ArrowsMatchAnyTonic: true,
                        BannerHint: "👀 只看 6 弦地铁站：3G · 5A · 7B · 8C · 10D · 12E")),

                new("5 弦地铁站路标：3C · 5D · 7E · 8F · 10G",
                    "再看从下数第 2 根的 5 弦（空弦 A）：同样盯住 3/5/7 品圆点——3 品是 C、5 品是 D、7 品是 E，紧挨 7 品的 8 品是 F，10 品是 G！\n6 弦和 5 弦加起来只需要记 10 个“地铁站”，全指板根音瞬间通透！",
                    0, "major", false, "", false, HighlightChord: "C",
                    KeyFormula: "5 弦路标口诀：『三 C 五 D 七是 E，八品紧挨就是 F，十品 G 来十二 A』",
                    PreferredLabelMode: FretboardLabelMode.NoteName,
                    Overlay: new(
                        VisibleStrings: [1],
                        MinVisibleFret: 0,
                        MaxVisibleFret: 12,
                        HideOutOfFocusNotes: true,
                        ArrowsMatchAnyTonic: true,
                        BannerHint: "👀 只看 5 弦地铁站：3C · 5D · 7E · 8F · 10G · 12A")),

                new("遇到 # / b 升降号别慌：先钉路标，左降 b 右升 #",
                    "谱子上看到 `F#`、`Bb`、`Eb` 怎么找？先钉住旁边的自然音地铁站：\n• **往右（琴身）进 1 品 = `#`（升半音）**\n• **往左（琴头）退 1 品 = `b`（降半音）**\n比如 5 弦 5 品是 D、7 品是 E，夹在中间的 6 品既叫 `D#` 也叫 `Eb`（同一品格两个名字，学名叫「等音」）。",
                    3, "major", false, "", false,
                    KeyFormula: "升降音秒杀法：6 弦 1 品 F → 2 品是 F#；5 弦 5 品 D → 6 品是 D#/Eb；5 弦 3 品 C → 1 品是 Bb",
                    PreferredLabelMode: FretboardLabelMode.NoteName,
                    Overlay: new(
                        VisibleStrings: [1],
                        MinVisibleFret: 1,
                        MaxVisibleFret: 10,
                        Arrows:
                        [
                            new(1, 5, 1, 6, "# 往右+1品", "#2F6B48", Curved: true),
                            new(1, 7, 1, 6, "b 往左-1品", "#EA580C", Curved: true)
                        ],
                        HideOutOfFocusNotes: true,
                        ArrowsMatchAnyTonic: true,
                        BannerHint: "👀 5 弦演示：5品(D)往右是 D#，7品(E)往左是 Eb（同品等音）"),
                    Quiz: new("🎯 随堂闯关：利用 5 弦地铁站口诀，请在上方指板的「5 弦」上点击找出『F 音（紧挨 7 品 E 的 8 品）』！",
                        TargetPitchClass: 5, RequiredStringIdx: 1, MinFret: 6, MaxFret: 10,
                        SuccessMessage: "一击即中！5 弦 8 品正是 F 音（紧挨 7 品 E）！"))
            ],
            Tier: TheoryLessonTier.Beginner,
            Glossary:
            [
                new("品标 / 品位", "Fret Marker / Fret", "镶嵌在 3/5/7/9/12 品的珍珠圆点路标，用来快速定位左右手品格。"),
                new("升号 / 降号", "Sharp (#) / Flat (b)", "# 表示升高 1 个半音（往琴身进 1 品），b 表示降低 1 个半音（往琴头退 1 品）。"),
                new("等音", "Enharmonic", "实际音高完全相同、但在不同调里记作不同名字的音（如 F# = Gb、D# = Eb）。"),
                new("根音", "Root Note", "决定一个和弦名字和最低稳定地基的核心音（如 C 和弦的根音是 C）。")
            ]),

        new("u8_23_capo_math", "🌱 初级 · 琴弦、看谱与品格规律", "05",
            "看懂「原调 / 选调 / 变调夹」：为什么夹 4 品弹 G 就是 B 调？",
            "一分钟算清变调夹加减法，遇到可怕的降 E / B / 升 F 调秒变零横按",
            [
                new("黄金公式：实际音高（原调）= 手按选调 + 夹的品数",
                    "变调夹（Capo）就像把吉他白色琴枕往右搬了 N 品，**每往右夹高 1 品 = 整把琴升高 1 个半音**！\n比如你手上按着最轻松的『C 调指法』，但变调夹夹在第 2 品（Capo 2）：C 往高数 2 个半音就是 D —— 所以手按的是 C-G-Am-F，耳朵听到的实际已经是 **D 大调**！点击下方「🎯 载入示范调」看上方指板的双排品号标尺。",
                    2, "major", false, "", false, HighlightChord: "C", Capo: 2,
                    KeyFormula: "正向公式：原曲实际调 = 谱面选调指法 + Capo 品数（例：C+Capo 2 = D · G+Capo 4 = B）",
                    PreferredLabelMode: FretboardLabelMode.NoteName,
                    Overlay: new(
                        MinVisibleFret: 2,
                        MaxVisibleFret: 6,
                        ShowCapoDualFretNumbers: true,
                        HideOutOfFocusNotes: false,
                        BannerHint: "👀 变调夹双坐标：底部灰色为琴颈真实品号，绿色 (+1/+2/+3) 为手按相对品位")),

                new("为什么原曲是 B 调、Eb 调，谱子上却写「选调 G / C 夹 3~4 品」？",
                    "木吉他弹唱有个公开秘密：90% 的谱子都优先用最好按、空弦共鸣最通透的 **C 调指法** 或 **G 调指法**！\n• 遇到原曲 **Eb 调**（比 C 高 3 半音）→ 夹 **Capo 3** 用 C 调指法；\n• 遇到原曲 **Bb 调**（比 G 高 3 半音）→ 夹 **Capo 3** 用 G 调指法；\n• 遇到原曲 **B 调**（比 G 高 4 半音）→ 夹 **Capo 4** 用 G 调指法，避开满屏大横按！",
                    3, "major", false, "", false, HighlightChord: "C", Capo: 3,
                    KeyFormula: "老手选调偏爱：原曲在 Db/D/Eb/E → 夹 1~4 品弹 C 调；原曲在 Ab/A/Bb/B → 夹 1~4 品弹 G 调！",
                    PreferredLabelMode: FretboardLabelMode.NoteName,
                    Overlay: new(
                        MinVisibleFret: 3,
                        MaxVisibleFret: 7,
                        ShowCapoDualFretNumbers: true,
                        HideOutOfFocusNotes: false,
                        BannerHint: "👀 Capo 3 + C 指法 = Eb 原调：手按相对第 3 品（琴颈第 6 品）即是 Eb")),

                new("唱歌飙不上去 / 太低沉？变调夹 3 秒自救",
                    "如果跟着原唱副歌高音劈叉，直接把变调夹往琴头退 2 品（降一个全音）立刻舒服很多！如果原本没夹夹子，可以在弦笺「✍ 写谱编曲」顶栏点『★ 选调/和声』一键推荐零大横按的变调夹组合。\n通常男女生互唱对方的歌，升降 **4～5 个半音**最贴合音域。",
                    3, "major", false, "", false, Capo: 3,
                    KeyFormula: "人声适配经验：太高唱破音 → Capo 退 2 品 · 男女声互换 → 通常相差 4～5 个半音",
                    PreferredLabelMode: FretboardLabelMode.NoteName,
                    Overlay: new(
                        VisibleStrings: [1],
                        MinVisibleFret: 3,
                        MaxVisibleFret: 8,
                        ShowCapoDualFretNumbers: true,
                        HideOutOfFocusNotes: true,
                        BannerHint: "🎯 聚焦 5 弦：Capo 3 下手按相对第 3 品 = 琴颈第 6 品 Eb"),
                    Quiz: new("🎯 随堂闯关：假设夹上 Capo 3（请先点下方「载入示范调」或直接按绝对品位思考）：琴颈「5 弦 6 品」对应的实际音高就是 Eb！请点击「5 弦 6 品」验证！",
                        TargetPitchClass: 3, RequiredStringIdx: 1, MinFret: 5, MaxFret: 7,
                        SuccessMessage: "一算即通！琴颈 5 弦 6 品正是 Eb——手上按着熟悉的 C 指法，发出的已是原汁原味的降 E 大调！"))
            ],
            Tier: TheoryLessonTier.Beginner,
            Glossary:
            [
                new("变调夹", "Capo", "夹在吉他某品充当「临时琴枕」的小工具，每往右夹 1 品整把琴升高 1 个半音。"),
                new("移调", "Transposition", "把整首歌的和弦与旋律整体升高或降低固定半音，以适配歌者的舒适音域。"),
                new("原调 / 实际音高", "Original Key / Concert Pitch", "原唱唱片或人声实际发出的真实调高（等于选调 + 变调夹品数）。"),
                new("选调指法", "Play Key / Chord Shapes", "你左手实际按出来的和弦手型套系（如用 C 调或 G 调的开放和弦套系）。")
            ]),

        new("u2_04_intervals", "🌱 初级 · 听懂和弦与顺阶家族", "06",
            "为什么和弦有“开心”和“难过”？只差 1 品的秘密",
            "听懂音程里的 1-5 骨架与 3 vs b3 情绪开关，一眼看穿大三与小三和弦",
            [
                new("纯五度（1 + 5）：硬朗中性的摇滚强力和弦地基",
                    "先看最稳固的两个搭档：根音 **1（R）** 和距离它 7 个半音的 **纯五度 5**。它们融合度极高、不开心也不难过——摇滚电吉他里常用的『强力和弦（Power Chord，如 C5、G5、A5）』就是只按 1 和 5，纯粹靠力量推进！\n在指板上，6/5/4 弦任意一点到下一根细弦往右 +2 品，永远是纯五度。",
                    0, "major_pent", false, "", false, HighlightChord: "C",
                    KeyFormula: "纯五度 (1→5) = 相差 7 个半音（6/5/4 弦到高一弦 +2 品就是摇滚强力和弦 1-5 手型！）",
                    PreferredLabelMode: FretboardLabelMode.Interval,
                    Overlay: new(
                        MinVisibleFret: 0,
                        MaxVisibleFret: 5,
                        VisibleIntervals: [0, 7],
                        Arrows:
                        [
                            new(1, 3, 2, 5, "纯五度 (+7半音)", "#267E55", Curved: false)
                        ],
                        HideOutOfFocusNotes: true,
                        BannerHint: "👀 仅显示根音 R(橙) 与纯五度 5(绿)：摇滚强力和弦的钢铁骨架")),

                new("大三度（3）vs 小三度（b3）：把三音退 1 品，阳光秒变忧郁！",
                    "既然 1 和 5 只是中性骨架，是谁决定了和弦是阳光开心还是忧伤深情？答案全在第 3 颗音——**三音**！\n• **大三和弦（1 - 3 - 5，如 A / E / C）**：三音距根音 4 个半音（大三度），明亮温暖；\n• **小三和弦（1 - b3 - 5，如 Am / Em / Cm）**：仅仅把三音**往左退 1 品**变成小三度 `b3`（3 个半音），情绪瞬间变得深沉忧郁！\n看上方指板 2 弦那根闪烁的橙色退 1 品箭头（A → Am），再点下方按钮亲耳对比！",
                    9, "major", false, "", false, HighlightChord: "A",
                    KeyFormula: "大三和弦 = 1 - 3 - 5（3音距根音 4 半音） · 小三和弦 = 1 - b3 - 5（三音退 1 品！）",
                    PreferredLabelMode: FretboardLabelMode.Interval,
                    CompareItems:
                    [
                        new("A 大三 (x02220)", "2弦2品是明亮的大三音 C#，听感阳光开阔", ChordSymbol: "A"),
                        new("Am 小三 (x02210)", "2弦退 1 品变为小三音 C，瞬间染上温柔忧伤！", ChordSymbol: "Am"),
                        new("C 大三 (1-3-5)", "含大三音 E，温暖晴朗", ChordSymbol: "C"),
                        new("Cm 小三 (1-b3-5)", "三音 E 退 1 品变 Eb，电影悲剧感扑面而来", ChordSymbol: "Cm")
                    ],
                    Overlay: new(
                        MinVisibleFret: 0,
                        MaxVisibleFret: 4,
                        Arrows:
                        [
                            new(4, 2, 4, 1, "退1品 (3→b3)", "#EA580C", Curved: true)
                        ],
                        HideOutOfFocusNotes: true,
                        BannerHint: "👀 A ↔ Am 只差 2 弦这 1 品：2品(C#) 退到 1品(C)，立刻由晴转雨")),

                new("协和负责落脚，张力负责推进",
                    "不仅三度有情绪，音乐里所有两个音之间的距离都叫『音程（Interval）』：\n• 协和音程（1、3、5、6）听起来平稳舒服，适合当句尾落脚；\n• 带有紧张感的音程（如相差 6 个半音的『三全音 b5/#4』、或相差 1 品的小二度）会让人悬着一颗心，推着音乐继续往前走！",
                    0, "major", false, "", false, HighlightChord: "C",
                    KeyFormula: "协和音程（1 / 3 / 5 / 6）= 稳定落脚 · 紧张音程（b2 / 4 / b5 / 7）= 制造悬念与推进",
                    PreferredLabelMode: FretboardLabelMode.Interval,
                    Overlay: new(
                        MinVisibleFret: 0,
                        MaxVisibleFret: 5,
                        HideOutOfFocusNotes: true,
                        BannerHint: "🎯 聚焦 0–5 品：找找紫色圆点标注的大三度 3 音（C 调里的 E）"),
                    Quiz: new("🎯 随堂闯关：在 C 大调（1=C, 3=E, 5=G）中，决定 C 和弦阳光色彩的大三度『3 音』是 E。请在指板上点击任意一个 E 音！",
                        TargetPitchClass: 4,
                        SuccessMessage: "找对啦！E 正是 C 的大三度（3音），停在它上面既有旋律甜味又无比稳定！"))
            ],
            Tier: TheoryLessonTier.Beginner,
            Glossary:
            [
                new("音程", "Interval", "任意两个音之间的高低距离（按半音数或度数衡量），决定了听觉上的协和或紧张。"),
                new("纯五度 / 强力和弦", "Perfect 5th / Power Chord", "相差 7 个半音的极度协和音程；只弹 1+5 构成硬朗中性的摇滚强力和弦（如 C5）。"),
                new("大三度 / 小三度", "Major 3rd / Minor 3rd", "大三度差 4 半音（明亮），小三度差 3 半音（忧郁），只差 1 品却决定整首曲子的悲喜。"),
                new("大三和弦 / 小三和弦", "Major / Minor Triad", "由 1-3-5（大）或 1-b3-5（小）三颗音叠成的基础三和弦，是流行弹唱的绝对主力。")
            ]),

        new("u6_17_diatonic_family", "🌱 初级 · 听懂和弦与顺阶家族", "07",
            "为什么一首歌老是这 6 个和弦？（1-5-6-4 与顺阶家族）",
            "学会罗马数字级数与 1-5-6-4 顺阶六兄弟，换任何调一眼看穿整首歌的骨架",
            [
                new("为什么 C 调歌里永远是 C、Dm、Em、F、G、Am？",
                    "一首歌不能把 12 个调的和弦乱炖在一起，否则会跑调难听。只用 C 大调自己的 7 颗音（C D E F G A B），像搭积木一样每隔一个音叠三层（1-3-5、2-4-6、3-5-7...），就会天然长出一套互相极其和谐的**「顺阶和弦家族」**！\n其中第 7 级减三和弦（Bdim）在民谣里较少单独用，剩下 **1/4/5 三个大三和弦 + 2/3/6 三个小三和弦**，就是撑起 90% 流行歌的「顺阶六兄弟」！",
                    0, "major", false, "", false, HighlightChord: "C",
                    KeyFormula: "大调顺阶六兄弟铁律：1(大) · 2(小) · 3(小) · 4(大) · 5(大) · 6(小) · [7°减]",
                    PreferredLabelMode: FretboardLabelMode.ScaleDegree,
                    Overlay: new(
                        MinVisibleFret: 0,
                        MaxVisibleFret: 4,
                        HideOutOfFocusNotes: true,
                        BannerHint: "👀 0–4 品开放区：C 调顺阶六兄弟 C · Dm · Em · F · G · Am 全在这里")),

                new("记住级数不记字母：1-5-6-4 在 C 调和 G 调其实是同一套！",
                    "专业乐手聊歌不说“先弹 C 再弹 G 再弹 Am 再弹 F”，而说 **“走 1 - 5 - 6 - 4（罗马数字 I - V - vi - IV）”**！\n• 放进 **C 调**：`C(1) → G(5) → Am(6) → F(4)`\n• 放进 **G 调**：`G(1) → D(5) → Em(6) → C(4)`\n点击下方对比胶囊，亲耳听听 C 调和 G 调的 1-5-6-4 是不是同一股熟悉的流行金曲味！",
                    0, "major", false, "", false, HighlightChord: "G",
                    KeyFormula: "高频金曲级数：1-5-6-4（万能副歌） · 6-4-1-5（燃系副歌） · 4-5-3-6-2-5-1（抒情芭乐）",
                    PreferredLabelMode: FretboardLabelMode.ScaleDegree,
                    CompareItems:
                    [
                        new("C 调 I 级 (C)", "C 调的家（1级大三）", ChordSymbol: "C", TonicPitch: 0, ScaleId: "major"),
                        new("C 调 V 级 (G)", "C 调的 5 级大三，推着回到 C", ChordSymbol: "G", TonicPitch: 0, ScaleId: "major"),
                        new("C 调 vi 级 (Am)", "C 调的 6 级小三，温柔抒情", ChordSymbol: "Am", TonicPitch: 0, ScaleId: "major"),
                        new("C 调 IV 级 (F)", "C 调的 4 级大三，开阔舒展", ChordSymbol: "F", TonicPitch: 0, ScaleId: "major")
                    ],
                    Overlay: new(
                        MinVisibleFret: 0,
                        MaxVisibleFret: 4,
                        HideOutOfFocusNotes: true,
                        BannerHint: "👀 切换 C / G / Am / F，感受 1-5-6-4 顺阶家族的和谐衔接")),

                new("小调顺阶怎么排？从第 6 级开始顺着数就行！",
                    "遇到悲伤的小调歌（如 A 小调）也不用重新背表：把 C 大调的 7 个兄弟从第 6 级 Am 开始排，就是 A 自然小调的顺阶和弦：`Am(i) · Bdim(ii°) · C(bIII) · Dm(iv) · Em(v，常改强力 E7) · F(bVI) · G(bVII)`！\n点下方「🎵 送入进行台试听」，马上用 1-5-6-4 跟弹你的第一段顺阶伴奏！",
                    0, "major", false, "", false, HighlightChord: "G7",
                    KeyFormula: "C 调六兄弟：C Dm Em F G Am · G 调六兄弟：G Am Bm C D Em · D 调六兄弟：D Em F#m G A Bm",
                    PreferredLabelMode: FretboardLabelMode.ScaleDegree,
                    Overlay: new(
                        MinVisibleFret: 0,
                        MaxVisibleFret: 5,
                        HideOutOfFocusNotes: true,
                        BannerHint: "🎯 聚焦 0–5 品：在 C 调中点击找出第 5 级属和弦的根音 G"),
                    Quiz: new("🎯 初级毕业闯关：在 C 大调（1=C, 2=D, 3=E, 4=F, 5=G, 6=A）里，第 5 级大三和弦的根音是 G。请在指板上点击找出 G 音！",
                        TargetPitchClass: 7,
                        SuccessMessage: "恭喜通关全部 7 节初级课！第 5 级 G 正是把音乐稳稳推回 C 调的引擎！"))
            ],
            PracticeDrillId: "u4_50_triad_up",
            PracticeChordSymbol: "Dm7",
            PracticeProgressionId: "pop_1564",
            Tier: TheoryLessonTier.Beginner,
            Glossary:
            [
                new("顺阶和弦", "Diatonic Chords", "只使用当前调音阶内部 7 颗音叠出来的天然和谐和弦家族。"),
                new("和弦级数 / 罗马数字", "Roman Numeral Analysis", "用大写 I/IV/V 表示大三和弦、小写 ii/iii/vi 表示小三和弦，实现全调通用记谱。"),
                new("三度叠置", "Stacking Thirds", "从某个音出发每隔一个音阶音叠三层（1-3-5、2-4-6...）构造和弦的基本方法。"),
                new("和弦进行", "Chord Progression", "多个和弦按时间顺序串成的伴奏骨架，例如经典万能的 I-V-vi-IV（1-5-6-4）。")
            ]),

        // ═══════════════════════════════════════════════════════════════════════════
        // 🎸 第二阶 · 中级（弹唱进阶与脱离死背 · 08–14 课）
        // ═══════════════════════════════════════════════════════════════════════════
        new("u1_03_octaves", "🎸 中级 · 八度、色彩和弦与低音线", "08",
            "八度找音与吉他唯一的“拐点”：为什么 2 弦要右偏 1 品？",
            "掌握两套八度三角手型，3 秒钟从低音弦顺藤摸瓜找出全指板同名音",
            [
                new("揭秘吉他调弦的唯一“拐点”：3 弦到 2 弦是大三度！",
                    "标准调弦 EADGBE 中，6→5、5→4、4→3、2→1 相邻弦全都是『纯四度（差 5 个半音）』，唯独 **『3 弦(G) → 2 弦(B)』只有『大三度（差 4 个半音）』**！\n这个设计让开放和弦变得好按，但也导致任何音阶或和弦指型一旦跨过 2 弦，就必须往右补偿 1 品！记住这唯一拐点，你就能看透全指板所有图形规律。",
                    0, "major", false, "", false,
                    KeyFormula: "调弦音程链：E —(纯四5)— A —(纯四5)— D —(纯四5)— G —【大三4！右偏1品】— B —(纯四5)— E",
                    PreferredLabelMode: FretboardLabelMode.NoteName,
                    Overlay: new(
                        VisibleIntervals: [0],
                        Arrows:
                        [
                            new(0, 8, 2, 10, "6→4弦 +2品", "#2F6B48", Curved: false),
                            new(1, 3, 3, 5, "5→3弦 +2品", "#2F6B48", Curved: false),
                            new(3, 5, 5, 8, "跨B弦 +3品!", "#EA580C", Curved: false)
                        ],
                        HideOutOfFocusNotes: true,
                        BannerHint: "👀 全指板只亮主音：绿线=不跨2弦(+2品)，橙线=跨过2弦右偏补1品(+3品)")),

                new("不跨 2 弦的「隔一弦、进两品」八度框",
                    "只要没碰到 2 弦，找高八度超级工整：**6 弦 n 品 = 4 弦 (n+2) 品；5 弦 n 品 = 3 弦 (n+2) 品**！\n比如 5 弦 3 品是 C，隔开 4 弦往右进 2 品，3 弦 5 品必然也是高八度 C——这就是流行摇滚与爵士吉他最爱弹的「八度双音手型」！",
                    0, "major", false, "", false,
                    KeyFormula: "低音区八度公式（不跨 2 弦）：6 弦 → 4 弦（+2 品） · 5 弦 → 3 弦（+2 品）",
                    PreferredLabelMode: FretboardLabelMode.NoteName,
                    Overlay: new(
                        VisibleStrings: [0, 1, 2, 3],
                        VisibleIntervals: [0],
                        Arrows:
                        [
                            new(0, 8, 2, 10, "隔1弦 +2品", "#2F6B48", Curved: false),
                            new(1, 3, 3, 5, "隔1弦 +2品", "#2F6B48", Curved: false)
                        ],
                        HideOutOfFocusNotes: true,
                        BannerHint: "👀 聚焦 6–3 弦：同品位隔一弦向右进 2 品必是高八度同名音")),

                new("跨过 2 弦的「隔一弦、进三品」与 6/1 弦同品铁律",
                    "一旦跨过 2 弦，把刚才的 +2 补偿 1 品变成 **+3 品** 即可：**4 弦 n 品 = 2 弦 (n+3) 品；3 弦 n 品 = 1 弦 (n+3) 品**！\n外加最省事的一条：**6 弦与 1 弦都是 E 弦，永远同品同名**！靠这两套几何手型，认清 6/5 弦路标就能 3 秒顺藤摸瓜找出全指板任意一根弦的音名。",
                    0, "major", false, "", false,
                    KeyFormula: "高音区八度（跨 2 弦）：4 弦 → 2 弦（+3 品） · 3 弦 → 1 弦（+3 品） · 6 弦 = 1 弦永远同品同名！",
                    PreferredLabelMode: FretboardLabelMode.NoteName,
                    Overlay: new(
                        VisibleIntervals: [0],
                        Arrows:
                        [
                            new(2, 10, 4, 13, "4→2弦 +3品", "#EA580C", Curved: false),
                            new(3, 5, 5, 8, "3→1弦 +3品", "#EA580C", Curved: false)
                        ],
                        HideOutOfFocusNotes: true,
                        BannerHint: "🎯 观察跨 B 弦 +3 品规律：请在 2 弦找出 C 音（1品或13品）"),
                    Quiz: new("🎯 随堂闯关：观察上方 4→2 弦（+3品）的八度规律，请在上方指板的「2 弦（B弦）」上点击找出任意一个 C 音！",
                        TargetPitchClass: 0, RequiredStringIdx: 4,
                        SuccessMessage: "完美验证！2 弦 1 品（或 13 品）就是 C 音——全指板找音再也不用从空弦一格格数啦！"))
            ],
            Tier: TheoryLessonTier.Intermediate,
            Glossary:
            [
                new("纯四度", "Perfect 4th", "相差 5 个半音的音程，标准调弦下 6→5、5→4、4→3、2→1 相邻弦全是纯四度。"),
                new("大三度拐点", "Major 3rd Offset (G→B)", "标准调弦唯独 3 弦 G 到 2 弦 B 只差 4 个半音，导致跨 2 弦时图形须右移 1 品。"),
                new("八度手型", "Octave Shape", "跨两根弦同时按出同名高低八度音的固定几何指型（+2 品或跨 B 弦 +3 品）。")
            ]),

        new("u2_05_triads_sus", "🎸 中级 · 八度、色彩和弦与低音线", "09",
            "告别死背和弦图：sus2 / sus4 / add9（与 dim / aug）只是动了一根手指！",
            "彻底搞懂民谣弹唱谱里最常出现的挂留、加九与增减和弦怎么改、怎么用",
            [
                new("挂留和弦 sus2 与 sus4：抽掉三音，只动一根手指让伴奏活起来！",
                    "『sus（Suspended 挂留）』意思是把决定悲喜的三音（3）暂时拿掉，换成邻近的 2 音（`sus2 = 1-2-5`，仙气空灵）或 4 音（`sus4 = 1-4-5`，蓄势待发想落回 3 音）！\n看上方 D 和弦的变形箭头：标准 D 按 1 弦 2 品，小指往前按 1 弦 3 品就是 **Dsus4**，抬起中指露 1 弦 0 品就是 **Dsus2**——弹唱间歇动这一根手指，伴奏瞬间高级十倍！",
                    2, "major", false, "", false, HighlightChord: "D",
                    KeyFormula: "sus2 = 1 - 2 - 5（空灵清澈） · sus4 = 1 - 4 - 5（悬停蓄势，极想回落到 3 音！）",
                    PreferredLabelMode: FretboardLabelMode.Interval,
                    CompareItems:
                    [
                        new("D (1-3-5)", "标准明亮的 D 大三和弦（1弦2品是 F#）", ChordSymbol: "D"),
                        new("Dsus4 (1-4-5)", "1弦2品进到3品 G，营造悬停期待感", ChordSymbol: "Dsus4"),
                        new("Dsus2 (1-2-5)", "松开1弦露出0品 E，现代民谣标志性的通透呼吸感", ChordSymbol: "Dsus2")
                    ],
                    Overlay: new(
                        MinVisibleFret: 0,
                        MaxVisibleFret: 4,
                        Arrows:
                        [
                            new(5, 2, 5, 3, "sus4 (+1品)", "#2563EB", Curved: true),
                            new(5, 2, 5, 0, "sus2 (空弦)", "#2F6B48", Curved: true)
                        ],
                        HideOutOfFocusNotes: true,
                        BannerHint: "👀 聚焦 D 和弦 1 弦：2品(3音)→3品变 Dsus4，2品→0品变 Dsus2")),

                new("民谣清澈密码 add9：保留三音，再在高音加一颗 9 音",
                    "千万别把 `add9` 和 `sus2` 搞混！`sus2` 丢掉了三音，而 **`add9（1-3-5-9）`** 既保留温暖的大三音 3，又在高音区加了一颗高八度的 2 音（也就是 9 音）！\n像 `Cadd9（x32033）`、`Gadd9` 既有大调甜美又有泛音清脆感，是周杰伦、毛不易、赵雷等民谣弹唱的绝对王牌。",
                    0, "major", false, "", false, HighlightChord: "Cadd9",
                    KeyFormula: "sus2 (1-2-5，无3音，中性空灵) ≠ add9 (1-3-5-9，有3音，甜美晶莹) ≠ 9和弦 (含 b7+9)",
                    PreferredLabelMode: FretboardLabelMode.Interval,
                    CompareItems:
                    [
                        new("C 标准三和弦", "干净朴素的基础伴奏声响", ChordSymbol: "C"),
                        new("Csus2 (1-2-5)", "拿掉三音 E，声音中性空旷", ChordSymbol: "Csus2"),
                        new("Cadd9 (1-3-5-9)", "保留 E 同时在 2 弦 3 品加入九音 D，层次瞬间丰富！", ChordSymbol: "Cadd9")
                    ],
                    Overlay: new(
                        MinVisibleFret: 0,
                        MaxVisibleFret: 4,
                        Arrows:
                        [
                            new(4, 1, 4, 3, "+九音 D (add9)", "#7C3AED", Curved: true)
                        ],
                        HideOutOfFocusNotes: true,
                        BannerHint: "👀 C → Cadd9：无名指/小指在 2 弦加按 3 品 D（9音），音色立刻晶莹")),

                new("顺手认全三和弦四大家族：减三（dim）与增三（aug）",
                    "除了最常见的大三（1-3-5）和小三（1-b3-5），三和弦家族还有两位戏剧配角：\n• **减三和弦 dim（1-b3-b5）**：把小三的五音再降半音，声音紧缩悬疑，常做半音过渡（如 `C → C#dim → Dm`）；\n• **增三和弦 aug（1-3-#5）**：把大三的五音升半音，充满奇幻漂浮膨胀感，常放在副歌前蓄力！",
                    0, "major", false, "", false, HighlightChord: "C",
                    KeyFormula: "三和弦四大家族：大三(1-3-5) · 小三(1-b3-5) · 减三 dim(1-b3-b5) · 增三 aug(1-3-#5)",
                    PreferredLabelMode: FretboardLabelMode.Interval,
                    CompareItems:
                    [
                        new("C (1-3-5)", "稳定晴朗的大三基准", ChordSymbol: "C"),
                        new("Cm (1-b3-5)", "柔和伤感的小三色彩", ChordSymbol: "Cm"),
                        new("Cdim (1-b3-b5)", "五音降半音，营造悬疑转折张力", ChordSymbol: "Cdim"),
                        new("Caug (1-3-#5)", "五音升半音，梦幻膨胀推进感", ChordSymbol: "Caug")
                    ],
                    Overlay: new(
                        MinVisibleFret: 0,
                        MaxVisibleFret: 5,
                        HideOutOfFocusNotes: true,
                        BannerHint: "🎯 聚焦 0–5 品：在 C 调中点击找出 Cadd9 添加的那颗 2/9 音（D）"),
                    Quiz: new("🎯 随堂闯关：Cadd9 是在 C (C-E-G) 基础上加了九音（即高八度的 2 级音）。请在上方指板点击找出 C 调的『2/9 音（D）』！",
                        TargetPitchClass: 2,
                        SuccessMessage: "答对了！D 音正是 C 调的 2 音（高八度即 9 音），2 弦 3 品那颗清脆的高音就是它！"))
            ],
            PracticeChordSymbol: "Cadd9",
            Tier: TheoryLessonTier.Intermediate,
            Glossary:
            [
                new("挂留和弦", "Suspended Chord (sus2 / sus4)", "用 2 音或 4 音暂时替代 3 音的和弦，制造悬空呼吸感或解决前的期待感。"),
                new("加九和弦 / 延伸音", "Add9 / Extension", "保留基础三和弦不变，额外叠加高八度的 2 音（9音），让伴奏更晶莹丰满。"),
                new("减三和弦", "Diminished Triad (dim)", "由 1-b3-b5 构成，内含三全音，听感紧缩悬疑，常用作半音经过桥梁。"),
                new("增三和弦", "Augmented Triad (aug)", "由 1-3-#5 构成，两个大三度对称叠加，听感梦幻漂浮、强烈渴望推向下一和弦。")
            ]),

        new("u2_06_seventh_chords", "🎸 中级 · 八度、色彩和弦与低音线", "10",
            "给和弦加“高级滤镜”：四大七和弦与顺阶七和弦全表",
            "在三和弦顶上再叠一颗七音，解锁都市抒情、R&B、蓝调与爵士质感",
            [
                new("大七 maj7（温柔滤镜）vs 小七 m7（丝绒质感）",
                    "把三和弦升级成都市流行/R&B 的秘诀，就是顶上再叠一颗 7 音！\n• **大七和弦 `maj7（1-3-5-7）`**：在大三和弦里加一颗离主音只差半音的大七度 `7`，非但不刺耳，反而极其浪漫松弛！开放 `Cmaj7（x32000）` 比 C 还少按一根手指，顺手又高级！\n• **小七和弦 `m7（1-b3-5-b7）`**：在小三和弦上加柔和的 `b7`，棱角全消如丝绒般温暖（开放 `Am7 = x02010` 同样少按一根手指！）。",
                    0, "major", false, "", false, HighlightChord: "Cmaj7",
                    KeyFormula: "maj7 = 1-3-5-7（浪漫松弛 · Cmaj7 抬起食指！） · m7 = 1-b3-5-b7（温柔丝绒 · Am7 抬起无名指！）",
                    PreferredLabelMode: FretboardLabelMode.Interval,
                    Overlay: new(
                        MinVisibleFret: 0,
                        MaxVisibleFret: 4,
                        Arrows:
                        [
                            new(4, 1, 4, 0, "C→Cmaj7 (露大七音B)", "#7C3AED", Curved: true)
                        ],
                        HideOutOfFocusNotes: true,
                        BannerHint: "👀 C → Cmaj7 只需松开 2 弦 1 品食指，露出空弦大七音 B！")),

                new("属七和弦 X7（1-3-5-b7）：内置“三全音橡皮筋”的推进器！",
                    "注意记号：单写数字 **`7`**（如 `G7`、`C7`、`E7`）表示大三和弦配 **小七度 `b7`**！\n为什么听到 `G7` 就浑身难受、迫切想落回 `C`？因为 G7 里的大三音 `B` 和小七音 `F` 刚好相差 6 个半音，构成极不稳定的 **「三全音（Tritone）」**，像拉满的橡皮筋一样强烈收束回 C 和弦的 `C-E`！",
                    0, "mixolydian", false, "", false, HighlightChord: "G7",
                    KeyFormula: "属七 (X7) = 1 - 3 - 5 - b7（3 音与 b7 音构成三全音张力，强烈驱动 V7 → I 解决！）",
                    PreferredLabelMode: FretboardLabelMode.Interval,
                    Overlay: new(
                        MinVisibleFret: 0,
                        MaxVisibleFret: 4,
                        PulsePitchClasses: [5],
                        Arrows:
                        [
                            new(5, 3, 5, 1, "G→G7 (加b7音F)", "#EA580C", Curved: true)
                        ],
                        HideOutOfFocusNotes: true,
                        BannerHint: "👀 G → G7：1 弦 3 品 G 降到 1 品 F（金色光环），拉满回归 C 的张力")),

                new("半减七 m7b5 与大调顺阶七和弦完整速查表",
                    "如果把 m7 的五音再降半音，得到 **`m7b5（又写作 ø7，1-b3-b5-b7）`**，它是小调 2-5-1（`Bm7b5 → E7 → Am`）的催泪核心。\n把初级第 07 课的顺阶六兄弟全升格成七和弦，记住一张总表：**`Imaj7 · ii7 · iii7 · IVmaj7 · V7（全调唯一属七！）· vi7 · viiø7`**！点下方四颗同根音胶囊一秒听出差异。",
                    0, "major", false, "", false, HighlightChord: "Dm7",
                    KeyFormula: "大调顺阶七和弦全表：Imaj7 · ii7 · iii7 · IVmaj7 · V7（唯一属七）· vi7 · viiø7(m7b5)",
                    PreferredLabelMode: FretboardLabelMode.Interval,
                    CompareItems:
                    [
                        new("Cmaj7 (1-3-5-7)", "温暖梦幻、慵懒漂浮的大七色彩", ChordSymbol: "Cmaj7"),
                        new("C7 (1-3-5-b7)", "蓝调张力十足、急切想往 F 解决的属七", ChordSymbol: "C7"),
                        new("Cm7 (1-b3-5-b7)", "柔和都市 R&B 质感的小七和弦", ChordSymbol: "Cm7"),
                        new("Cm7b5 (1-b3-b5-b7)", "深邃凝重的半减七色彩", ChordSymbol: "Cm7b5")
                    ],
                    Overlay: new(
                        MinVisibleFret: 0,
                        MaxVisibleFret: 5,
                        HideOutOfFocusNotes: true,
                        BannerHint: "🎯 聚焦 0–5 品：在 C 大调中点击找出 G7 里的核心小七音 F"),
                    Quiz: new("🎯 随堂闯关：G7 (G-B-D-F) 与 Gmaj7 (G-B-D-F#) 只差七音！请在上方 C 大调指板点击找出 G7 里的『小七音 F』！",
                        TargetPitchClass: 5,
                        SuccessMessage: "精准！F 正是 G 的小七音（b7），它和 G7 里的 B 音构成三全音，推着耳朵回到 C 和弦！"))
            ],
            PracticeDrillId: "u4_54_7th_up",
            PracticeChordSymbol: "Cmaj7",
            PracticeProgressionId: "jazz_251",
            Tier: TheoryLessonTier.Intermediate,
            Glossary:
            [
                new("七和弦", "Seventh Chord", "在三和弦上再叠加七度音形成的四音和弦，分 maj7 / 7 / m7 / m7b5 四大主力。"),
                new("属七和弦", "Dominant 7th (V7)", "大三和弦加小七度（1-3-5-b7），顺阶里唯独 V 级天然是属七，拥有最强回家拉力。"),
                new("半减七和弦", "Half-Diminished 7th (ø7 / m7b5)", "减三和弦加小七度（1-b3-b5-b7），常用于自然大调第 7 级与小调 2-5-1 二级。"),
                new("三全音", "Tritone", "相差 6 个半音（3 个全音）的紧绷音程，是属七和弦催人解决回主和弦的物理动力。")
            ]),

        new("u7_20_slash_bassline", "🎸 中级 · 八度、色彩和弦与低音线", "11",
            "斜杠和弦（G/B、D/F#）：把伴奏低音变成流动的大提琴",
            "看懂分子/分母转位低音记号，把生硬跳跃的伴奏升级成丝滑下行旋律线",
            [
                new("斜杠记号『X / Y』不是除法！左边是和弦，右边是最低音",
                    "谱子上看到 `G/B`、`D/F#`、`C/E` 千万别发懵：**斜杠左边（分子）是右手整体要弹的和弦，斜杠右边（分母）指定「最粗那根最低音必须弹哪个音」**！\n例如 `G/B（x20033）`：不弹 6 弦 G，改从 5 弦 2 品的三音 B 作为最低音（学名叫「第一转位」）！",
                    0, "major", false, "", false, HighlightChord: "G/B",
                    KeyFormula: "X / Y 读法 = 弹 X 和弦，但把最低根音换成 Y（常见：G/B · D/F# · C/E · Am/G · F/C）",
                    PreferredLabelMode: FretboardLabelMode.NoteName,
                    Overlay: new(
                        MinVisibleFret: 0,
                        MaxVisibleFret: 4,
                        HideOutOfFocusNotes: true,
                        BannerHint: "👀 0–4 品聚焦 G/B：5 弦 2 品 B 替代 6 弦 G 成为最低音")),

                new("化大跳为阶梯漫步：卡农式顺滑下行低音线",
                    "原来弹 `C → G → Am → Em → F`，低音在 `C→G→A→E→F` 东跳西跳；把 G 换成 `G/B`、Em 换成 `Am/G` 后，看看上方指板 5/6 弦上的绿色下行轨迹：\n**`5弦3品(C) → 2品(B) → 0品(A) → 6弦3品(G) → 1品(F)`**——一把木吉他瞬间弹出大提琴般的流动线条！",
                    0, "major", false, "", false, HighlightChord: "C/E",
                    KeyFormula: "C 调顺滑低音神级模板：C(1) → G/B(7) → Am(6) → Am/G(5) → F(4) → C/E(3) → Dm7(2) → G(5)",
                    PreferredLabelMode: FretboardLabelMode.NoteName,
                    CompareItems:
                    [
                        new("C (低音 C)", "5弦3品 C 起步，稳重扎实", ChordSymbol: "C"),
                        new("G/B (低音下行到 B)", "5弦2品 B 顺阶往下走半音，比原位 G 温柔百倍！", ChordSymbol: "G/B"),
                        new("Am (低音落到 A)", "5弦空弦 A 自然承接，低音如流水般连贯", ChordSymbol: "Am"),
                        new("D/F# (G调下行过渡)", "G → D/F# → Em 中拇指扣 6 弦 2 品 F# 的民谣必杀技！", ChordSymbol: "D/F#")
                    ],
                    Overlay: new(
                        VisibleStrings: [0, 1],
                        MinVisibleFret: 0,
                        MaxVisibleFret: 4,
                        Arrows:
                        [
                            new(1, 3, 1, 2, "C→B", "#2F6B48", Curved: true),
                            new(1, 2, 1, 0, "B→A", "#2F6B48", Curved: true),
                            new(1, 0, 0, 3, "A→G", "#2563EB", Curved: false),
                            new(0, 3, 0, 1, "G→F", "#2F6B48", Curved: true)
                        ],
                        HideOutOfFocusNotes: true,
                        BannerHint: "👀 聚焦 5/6 弦低音阶梯：C(3) → B(2) → A(0) → G(3) → F(1) 丝滑下行")),

                new("低音持续音（Pedal Point）：上面换和弦、下面低音钉死不动",
                    "还有一种高级斜杠像 **`Dm7/G`** 或 **`F/G`**（常用于进副歌前或结尾）：上面高音弦换着和弦色彩，最粗的低音却纹丝不动钉死在 5 级 G 上，蓄满期待感后再稳稳落回 Cmaj7！\n点下方「🎵 送入进行台试听」，马上整段听听这条顺滑下行线。",
                    7, "major", false, "", false, HighlightChord: "D/F#",
                    KeyFormula: "属持续低音万能结尾：Dm7/G（或 F/G） → Cmaj7 · G 调民谣标配：G → D/F# → Em",
                    PreferredLabelMode: FretboardLabelMode.NoteName,
                    Overlay: new(
                        VisibleStrings: [0],
                        MinVisibleFret: 0,
                        MaxVisibleFret: 4,
                        Arrows:
                        [
                            new(0, 3, 0, 2, "G→F#", "#EA580C", Curved: true),
                            new(0, 2, 0, 0, "F#→E", "#2F6B48", Curved: true)
                        ],
                        HideOutOfFocusNotes: true,
                        ArrowsMatchAnyTonic: true,
                        BannerHint: "🎯 聚焦 6 弦：G(3品) → D/F#(2品) → Em(0品)，点出 6 弦 2 品 F#"),
                    Quiz: new("🎯 随堂闯关：在 G 大调经典连接『G → D/F# → Em』中，D/F# 的最低音按在 6 弦 2 品。请点击指板「6 弦 2 品」听听这颗过渡音！",
                        TargetPitchClass: 6, RequiredStringIdx: 0, MinFret: 1, MaxFret: 3,
                        SuccessMessage: "就是它！6 弦 3 品(G) → 2 品(F#) → 0 品(E)，拇指顺势一扣，民谣前奏精髓到手！"))
            ],
            PracticeChordSymbol: "G/B",
            CustomProgressionChords: "C,G/B,Am,Am/G,F,C/E,Dm7,G",
            Tier: TheoryLessonTier.Intermediate,
            Glossary:
            [
                new("斜杠和弦", "Slash Chord", "记作 X/Y 的和弦，代表上方弹 X 和弦、下方最低音改弹 Y。"),
                new("和弦转位", "Chord Inversion", "不再用根音做最低音，改用三音做底（第一转位如 G/B）或五音做底（第二转位如 C/G）。"),
                new("级进低音线", "Stepwise Bassline", "让相邻和弦的最低音按全音或半音连续阶梯移动，产生大提琴般的流动感。"),
                new("低音持续音", "Pedal Point", "上方和弦持续变换、下方低音固定钉在同一颗音上不动（如 Dm7/G），营造电影蓄力感。")
            ]),

        new("m2_12_barre_ea_shapes", "🎸 中级 · 横按平移、右手律动与扒歌", "12",
            "大横按不用死背：用 E 形和 A 形两把尺子推遍 12 调",
            "把食指当成移动变调夹，结合 6/5 弦地铁站路标推算出全指板大小横按",
            [
                new("大横按的真相：食指就是一根长在手上的移动变调夹！",
                    "新手最怕背 F、Bm、Bb、C#m 这些大横按，其实根本不需要一个一个背！\n你只需要用中指、无名指、小指按出最熟的开放 **`E / Em`** 和 **`A / Am`**，空出食指横躺压住全部弦，整只手往右平移——**食指压在第几品，就相当于给开放手型夹了第几品变调夹**！",
                    5, "major", false, "", false, HighlightChord: "F",
                    KeyFormula: "大横按本质：食指 = 移动琴枕（Barre） · 6 弦找根音套 E/Em 形 · 5 弦找根音套 A/Am 形",
                    PreferredLabelMode: FretboardLabelMode.NoteName,
                    Overlay: new(
                        MinVisibleFret: 0,
                        MaxVisibleFret: 8,
                        Arrows:
                        [
                            new(0, 0, 0, 1, "E→F (+1品)", "#2F6B48", Curved: true),
                            new(0, 1, 0, 3, "F→G (+2品)", "#2F6B48", Curved: true),
                            new(0, 3, 0, 5, "G→A (+2品)", "#2F6B48", Curved: true)
                        ],
                        HideOutOfFocusNotes: true,
                        ArrowsMatchAnyTonic: true,
                        BannerHint: "👀 E 形横按沿 6 弦平移：0品 E → 1品 F → 3品 G → 5品 A → 7品 B")),

                new("第一把尺子「6 弦根音 · E / Em 形」：1F · 3G · 5A · 7B",
                    "配合第 04 课背过的 6 弦地铁站（1F · 3G · 5A · 7B · 8C），食指按在哪一品，就是哪个和弦：\n• 压满按大三 E 形 → 1 品 `F`、3 品 `G`、5 品 `A`、7 品 `B`；\n• **抬起中指**变 Em 形 → 1 品 `Fm`、3 品 `Gm`、5 品 `Am`、7 品 `Bm`！\n点击下方对比按钮，亲眼看同一个 E 形手型沿 6 弦平移。",
                    7, "major", false, "", false, HighlightChord: "G",
                    KeyFormula: "6 弦横按尺（E / Em 形）：食指在 1品=F/Fm · 3品=G/Gm · 5品=A/Am · 7品=B/Bm（抬中指即变小三！）",
                    PreferredLabelMode: FretboardLabelMode.NoteName,
                    CompareItems:
                    [
                        new("E 开放基准 (0品)", "6弦空弦 E，中/无名/小指腾出食指练习", ChordSymbol: "E"),
                        new("F 大横按 (1品 E形)", "整个 E 手型右移 1 品，食指压 1 品", ChordSymbol: "F"),
                        new("Fm 小横按 (1品 Em形)", "仅抬起中指，3弦降半音立刻变忧郁 Fm！", ChordSymbol: "Fm"),
                        new("A 五品横按 (5品 E形)", "推到 6 弦 5 品圆点即高把位 A 和弦", ChordSymbol: "A")
                    ],
                    Overlay: new(
                        MinVisibleFret: 0,
                        MaxVisibleFret: 7,
                        Arrows:
                        [
                            new(0, 1, 0, 3, "F→G", "#2563EB", Curved: true),
                            new(0, 3, 0, 5, "G→A", "#2563EB", Curved: true)
                        ],
                        HideOutOfFocusNotes: true,
                        ArrowsMatchAnyTonic: true,
                        BannerHint: "👀 6 弦 E 形平移尺：认清 6 弦根音位置，推遍全指板大/小和弦")),

                new("第二把尺子「5 弦根音 · A / Am 形」：1Bb · 2B · 3C · 5D",
                    "同理，把开放 `A / Am` 手型沿 5 弦路标平移（6 弦哑音不弹）：\n• 食指压 1 品 = `Bb / Bbm`；\n• 食指压 2 品 = `B / Bm`（最常见的大横按 Bm 就是这么来的！）；\n• 食指压 3 品 = `C / Cm`；压 5 品 = `D / Dm`！\n手按酸了？先把大拇指抵在琴颈正背面、食指略微往外侧翻用硬侧边贴紧品丝，省力一半！",
                    2, "natural_minor", false, "", false, HighlightChord: "Bm",
                    KeyFormula: "5 弦横按尺（A / Am 形）：1品=Bb/Bbm · 2品=B/Bm · 3品=C/Cm · 5品=D/Dm · 7品=E/Em",
                    PreferredLabelMode: FretboardLabelMode.NoteName,
                    CompareItems:
                    [
                        new("Am 开放基准 (0品)", "5弦空弦 A，记住 Am 内部手型", ChordSymbol: "Am"),
                        new("Bm 大横按 (2品 Am形)", "Am 整体右移 2 品，食指横按 2 品，G 调必用！", ChordSymbol: "Bm"),
                        new("Cm 大横按 (3品 Am形)", "继续右移 1 品到 5 弦 3 品 C，就是 Cm！", ChordSymbol: "Cm")
                    ],
                    Overlay: new(
                        VisibleStrings: [1, 2, 3, 4, 5],
                        MinVisibleFret: 0,
                        MaxVisibleFret: 7,
                        Arrows:
                        [
                            new(1, 0, 1, 2, "Am→Bm (+2品)", "#7C3AED", Curved: true),
                            new(1, 2, 1, 3, "Bm→Cm (+1品)", "#7C3AED", Curved: true),
                            new(1, 3, 1, 5, "Cm→Dm (+2品)", "#7C3AED", Curved: true)
                        ],
                        HideOutOfFocusNotes: true,
                        ArrowsMatchAnyTonic: true,
                        BannerHint: "🎯 5 弦 Am 形平移尺：请问 Bm 的根音在 5 弦第几品？点出来！"),
                    Quiz: new("🎯 随堂闯关：用 5 弦 A/Am 形横按尺推算，G 调最常见的 Bm 和弦根音在「5 弦 2 品（B）」。请点击指板「5 弦 2 品」验证！",
                        TargetPitchClass: 11, RequiredStringIdx: 1, MinFret: 1, MaxFret: 3,
                        SuccessMessage: "推算神速！5 弦 2 品正是 B——学会 E 形与 A 形两把尺，12 个调的横按全打通！"))
            ],
            PracticeChordSymbol: "Bm",
            Tier: TheoryLessonTier.Intermediate,
            Glossary:
            [
                new("大横按", "Barre Chord", "用左手食指横压同一品多根琴弦充当移动琴枕、其余手指组成和弦的封闭按法。"),
                new("封闭和弦 / 移动把位", "Closed / Movable Voicing", "不含空弦音的和弦手型，只要沿琴颈左右平移即可快速弹出全部 12 个调同名性质和弦。"),
                new("E 形 / A 形横按", "E-Shape / A-Shape Barre", "分别以 6 弦和 5 弦为根音锚点的两大主力大横按模板，覆盖 90% 流行弹唱高把位和弦。")
            ]),

        new("m2_13_right_hand_grooves", "🎸 中级 · 横按平移、右手律动与扒歌", "13",
            "右手伴奏律动：同样 4 个和弦，怎么弹出完全不同的风格？",
            "分解、切分扫弦、打板切音与右手闷音一次讲清，直连 16 套伴奏律动工坊",
            [
                new("吉他编配一半靠左手和弦，一半靠右手律动织体！",
                    "同样是 `C - G - Am - F` 四个和弦，为什么高手弹出来一会儿像校园民谣、一会儿像摇滚燃曲、一会儿像都市 R&B？秘密全在右手！\n主歌安静叙事时常用**分解和弦**（如经典 `5-3-2-3-1-3-2-3`：拇指 `T` 自动踩当前和弦 6/5/4 弦根音，食/中/无名指分管 3/2/1 弦，并保持延音 `Let Ring` 不闷断）。",
                    0, "major", false, "", false, HighlightChord: "C",
                    KeyFormula: "民谣分解黄金分工：大拇指 T 管 6/5/4 根音弦 · 食指 i 管 3 弦 · 中指 m 管 2 弦 · 无名指 a 管 1 弦",
                    PreferredLabelMode: FretboardLabelMode.NoteName,
                    Overlay: new(
                        MinVisibleFret: 0,
                        MaxVisibleFret: 4,
                        Arrows:
                        [
                            new(1, 3, 3, 0, "T根音→3弦", "#2F6B48", Curved: false),
                            new(3, 0, 4, 1, "3→2弦", "#2563EB", Curved: false),
                            new(4, 1, 5, 0, "2→1弦", "#7C3AED", Curved: false)
                        ],
                        HideOutOfFocusNotes: true,
                        BannerHint: "👀 C 和弦分解路径：5弦根音 → 3弦 → 2弦 → 1弦，全程保留指延音")),

                new("副歌情绪推高：万能切分扫弦与反拍打板切音（✕）",
                    "进副歌需要厚度和推进感，切到扫弦最有效：\n• **万能民谣切分扫弦（`↓  ↓↑  ↑↓↑`）**：关键在于第 3 拍正拍「空挥不碰弦」，借反拍上扫制造轻盈弹跳的切分律动；\n• **反拍打板切音（`✕`）**：在第 2 拍与第 4 拍用右手大鱼际/拇指轻拍琴弦发出清脆“嚓”的鼓点声，一个人弹唱就自带爵士鼓军鼓！",
                    0, "major", false, "", false, HighlightChord: "G",
                    KeyFormula: "万能切分扫弦口诀：下 · 下上 · (空)上下上（手腕始终像节拍器一样均匀上下摆动不卡顿！）",
                    PreferredLabelMode: FretboardLabelMode.ScaleDegree,
                    CompareItems:
                    [
                        new("C (根音 5 弦)", "分解时拇指拨 5 弦，扫弦从 5 弦往下扫", ChordSymbol: "C"),
                        new("G (根音 6 弦)", "6 弦饱满低音，副歌扫弦厚度拉满", ChordSymbol: "G"),
                        new("Am (根音 5 弦)", "5 弦空弦起步，进 2/4 拍打板切音极带感", ChordSymbol: "Am"),
                        new("F (根音 6 弦/4 弦)", "低音厚实推进，可做闷音八分驱动", ChordSymbol: "F")
                    ],
                    Overlay: new(
                        MinVisibleFret: 0,
                        MaxVisibleFret: 4,
                        HideOutOfFocusNotes: true,
                        BannerHint: "👀 注意不同和弦的最低根音弦：G/F 在 6 弦，C/Am 在 5 弦，D/Dm 在 4 弦")),

                new("高级质感加料：右手闷音（P.M.）、交替低音与 Bossa 切分",
                    "想让编曲立刻拉开层次，还有三招利器：\n• **右手手掌闷音（`P.M.`）**：右手小指侧肉垫轻贴琴桥白色下弦枕，弹出短促紧实的“闷哒哒”颗粒感（摇滚主歌/副歌前爬坡必用）；\n• **交替低音（Travis Picking）**：大拇指在根音和五音两根低音弦上来回踩节拍；\n• 点击下方「🥁 去 16 套律动工坊试听」，直接把这 16 种律动套进和弦一键听声并生成六线谱！",
                    0, "major", false, "", false, HighlightChord: "Dm",
                    KeyFormula: "段落动态设计：主歌(分解/闷音收着弹) → 预副歌(八分闷音爬坡) → 副歌(全扫/打板放开弹)",
                    PreferredLabelMode: FretboardLabelMode.NoteName,
                    Overlay: new(
                        VisibleStrings: [2, 3, 4, 5],
                        MinVisibleFret: 0,
                        MaxVisibleFret: 4,
                        HideOutOfFocusNotes: true,
                        BannerHint: "🎯 聚焦 Dm 和弦 (xx0231)：4 弦空弦 D 正是它的拇指根音起点"),
                    Quiz: new("🎯 随堂闯关：分解弹奏 Dm 和弦（xx0231）时，右手大拇指应该先拨响哪根弦的空弦根音 D？请点击「4 弦 0 品」！",
                        TargetPitchClass: 2, RequiredStringIdx: 2, MinFret: 0, MaxFret: 0,
                        SuccessMessage: "根音定位精准！4 弦空弦 D 是 D/Dm 和弦的拇指起点——快点下方按钮去体验 16 套伴奏律动吧！"))
            ],
            PracticeProgressionId: "pop_1564",
            PracticeGrooveId: "fs_53231323",
            Tier: TheoryLessonTier.Intermediate,
            Glossary:
            [
                new("分解和弦 / 琶音", "Arpeggio / Fingerpicking", "把和弦里的各根琴弦按节奏拆开逐音拨响（如 53231323），听感细腻抒情。"),
                new("切分音", "Syncopation", "把重音故意落在反拍或弱拍上（如万能扫弦第 3 拍空挥），制造流动摇摆的律动感。"),
                new("右手闷音", "Palm Mute (P.M.)", "用右手掌侧轻贴琴桥弦枕压制延音，弹出紧实有推动力的颗粒节奏。"),
                new("拍弦打板 / 交替低音", "Percussive Slap / Travis Picking", "拍弦模拟军鼓反拍节拍；交替低音让大拇指在两根低音弦交替行走营造双吉他质感。")
            ]),

        new("u8_24_ear_transcribing", "🎸 中级 · 横按平移、右手律动与扒歌", "14",
            "零基础 4 步听音定调与扒谱：不靠绝对音感扒出第一首歌",
            "按「哼尾音抓主音 → 一扫辨明暗 → 盯贝斯套 6 兄弟 → 顺手摸前奏」亲手扒歌",
            [
                new("第 1 步 · 哼尾音抓主音（Home Note）：1 分钟锁定“家”在哪",
                    "扒谱根本不需要天生的绝对音感！播放你想扒的歌（尤其是副歌最后一句结束处），心里顺着歌曲把那个最稳、感觉“彻底唱完回家了”的长音『嗯——』哼出来；\n然后在吉他 1 弦或 2 弦上逐品滑音比对，撞到和嘴里哼的一模一样的那一品——90% 的情况下，它就是大调的 `1(Do)` 或小调的 `6(La)`！",
                    7, "major", false, "", false,
                    KeyFormula: "定调第 1 铁律：找段落『最有终结感的收尾音』→ 在单弦滑音撞出同音高 → 锁定候选主音！",
                    PreferredLabelMode: FretboardLabelMode.NoteName,
                    Overlay: new(
                        VisibleStrings: [5],
                        MinVisibleFret: 0,
                        MaxVisibleFret: 12,
                        Arrows:
                        [
                            new(5, 0, 5, 3, "单弦滑音撞主音 G", "#2F6B48", Curved: true)
                        ],
                        HideOutOfFocusNotes: true,
                        BannerHint: "👀 聚焦 1 弦：沿着单弦滑音比对嘴里哼出的收尾“回家音”")),

                new("第 2 步 · 一扫辨明暗：是阳光大调，还是叙事小调？",
                    "假设刚才在吉他上摸出的收尾回家音是 `G`：直接在这颗根音上分别扫一下 **`G 大三和弦`** 和 **`Gm 小三和弦`** 跟原曲核对！\n如果 G 大三严丝合缝，全曲就是 **G 大调**（顺阶六兄弟：`G Am Bm C D Em`）；如果 Gm 更贴合忧郁，全曲就是 **G 小调**！",
                    7, "major", false, "", false, HighlightChord: "G",
                    KeyFormula: "定调第 2 铁律：主音配大三贴合 = X 大调 · 主音配小三贴合 = X 小调",
                    PreferredLabelMode: FretboardLabelMode.ScaleDegree,
                    CompareItems:
                    [
                        new("试扫 G 大三和弦", "若与原曲收尾气质严丝合缝 → 锁定 G 大调！", ChordSymbol: "G"),
                        new("试扫 Gm 小三和弦", "若原曲收尾偏冷峻忧伤 → 锁定 G 小调（同 Bb 大调音库）！", ChordSymbol: "Gm")
                    ],
                    Overlay: new(
                        MinVisibleFret: 0,
                        MaxVisibleFret: 5,
                        HideOutOfFocusNotes: true,
                        BannerHint: "👀 0–5 品对比 G vs Gm：一扫定乾坤")),

                new("第 3 步 · 盯死贝斯抓根音：调一定，候选只剩 6 个和弦！",
                    "定好调后，和弦候选范围瞬间从几百个缩小到『调内 6 个常用和弦』！戴上耳机（或在弦笺「🎧 真歌定调台」一键开启**贝斯低频滤镜**）重点听每小节第 1 拍最低沉的贝斯根音，再套入常见套路：\n• 听到 `1 → 5 → 6 → 4`（G-D-Em-C）或 `6 → 4 → 1 → 5`（Em-C-G-D）；\n• 听到连贯下行多半是卡农或斜杠转位（`G - D/F# - Em - Em/D - C`）！",
                    7, "major", false, "", false, HighlightChord: "Em",
                    KeyFormula: "流行扒谱四大命中王：1-5-6-4 · 6-4-1-5 · 4-5-3-6-2-5-1 · 1-6-4-5",
                    PreferredLabelMode: FretboardLabelMode.ScaleDegree,
                    Overlay: new(
                        VisibleStrings: [0, 1],
                        MinVisibleFret: 0,
                        MaxVisibleFret: 7,
                        HideOutOfFocusNotes: true,
                        BannerHint: "👀 聚焦 6/5 弦贝斯区：每小节第 1 拍先抓最低根音定级数")),

                new("第 4 步 · 前奏/间奏单音怎么扒？80% 就藏在当前和弦手型里！",
                    "扒指弹或前奏旋律时千万别大海捞针！先把刚才扒出来的背景和弦按在左手上——原曲绝大多数前奏单音和击勾加花，就乖乖躺在你正按着的和弦指型和邻近两品里！\n快点下方传送门，去「🎧 真歌定调台」导入一首本地 MP3 亲手实战，或去「👂 五阶练耳」每天练 5 分钟！",
                    7, "major_pent", false, "", false, HighlightChord: "G",
                    KeyFormula: "扒谱闭环：哼尾音定主音 → 扫大小三辨调性 → 盯贝斯定和弦级数 → 在和弦手型内摸旋律！",
                    PreferredLabelMode: FretboardLabelMode.ScaleDegree,
                    Overlay: new(
                        MinVisibleFret: 0,
                        MaxVisibleFret: 5,
                        HideOutOfFocusNotes: true,
                        BannerHint: "🎯 聚焦 G 大调 0–5 品：点击找出第 4 级（IV 级）和弦的根音 C"),
                    Quiz: new("🎯 中级毕业闯关：假设你已锁定一首歌是 G 大调，某小节贝斯低音落在了第 4 级（IV级）。请在上方 G 大调指板点击找出这颗『4 级根音（C）』！",
                        TargetPitchClass: 0,
                        SuccessMessage: "恭喜通关全部中级课！G 大调 4 级正是 C 和弦——快去「真歌定调台」扒一首你最爱的歌吧！"))
            ],
            PracticeProgressionId: "pop_1645",
            Tier: TheoryLessonTier.Intermediate,
            Glossary:
            [
                new("相对音感", "Relative Pitch", "通过听出音与主音之间的相对高低关系（级数）来扒歌的能力，人人可后天练成。"),
                new("主音 / 调性中心", "Tonic / Tonal Center", "整首歌最有归属感、最稳定的“家音”（大调的 1 级或小调的 6/i 级）。"),
                new("扒谱 / 听写", "Transcription / Ear Training", "不依赖现成乐谱，直接用耳朵听辨原曲的调号、和弦进行与旋律并记录下来。"),
                new("根音贝斯线", "Root Bassline", "每小节拍头由贝斯或吉他低音弦奏出的最低和声支撑音，是听辨和弦的第一线索。")
            ],
            OpenRealSongDeckPortal: true,
            OpenEarTrainerPortal: true),

        // ═══════════════════════════════════════════════════════════════════════════
        // 🔥 第三阶 · 进阶（指板贯通与即兴加花 · 15–20 课）
        // ═══════════════════════════════════════════════════════════════════════════
        new("u3_07_pentatonic_secret", "🔥 进阶 · 五声音阶与关系大小调", "15",
            "吉他手“防跑调神器”：五声音阶为什么怎么弹都好听？",
            "看透为什么要抽掉 4 和 7 两个敏感音，掌握吉他上最顺手的每弦双音胶囊",
            [
                new("为什么新手拿七声音阶即兴容易“踩雷”？",
                    "在大调主和弦（1-3-5）铺底时，自然大调 7 个音里藏着两颗“敏感音”：\n• 重重停在 **`4 音（Fa）`** 上，它会和背景里的大三音 `3（Mi）` 产生尖锐的小二度半音打架（学名「避用音 Avoid Note」）；\n• 停在 **`7 音（Si）`** 上则会悬在半空落不下来，总想往上解决回 `1`。\n看上方指板金色高亮圈出的正是 `4(F)` 和 `7(B)` 这两颗敏感音！",
                    0, "major", true, "G", false, HighlightChord: "C",
                    KeyFormula: "4 级（Fa）宜作经过音滑向 3 音（Mi） · 7 级（Si）宜向上半音解决回 1 音（Do）",
                    PreferredLabelMode: FretboardLabelMode.ScaleDegree,
                    Overlay: new(
                        MinVisibleFret: 4,
                        MaxVisibleFret: 9,
                        PulseIntervals: [5, 11],
                        HideOutOfFocusNotes: false,
                        BannerHint: "👀 金色脉冲圈出 4(F) 与 7(B)：这就是容易半音打架/悬空的两颗敏感音")),

                new("抽掉 4 和 7 = 万能五声音阶（每弦恰好 2 个音！）",
                    "把 `4` 和 `7` 这两个半音碰撞源头一抽掉，剩下的 **`1 - 2 - 3 - 5 - 6`** 没有任何半音关系，随便停在哪个音上都与背景和谐共鸣！\n更妙的是，它在吉他上天然变成极其工整的 **「每根弦 2 个音（双音胶囊）」**——推弦、击勾、滑音顺手到飞起！",
                    0, "major_pent", true, "ALL", true,
                    KeyFormula: "大调五声音阶 = 1 - 2 - 3 - 5 - 6（中国宫商角徵羽同构 · 零半音冲突 · 每弦 2 音双音胶囊）",
                    PreferredLabelMode: FretboardLabelMode.ScaleDegree,
                    CompareItems:
                    [
                        new("C 自然大调 (7音)", "含 4(F) 与 7(B)，叙事完整但落音需讲究解决", TonicPitch: 0, ScaleId: "major"),
                        new("C 大调五声 (5音)", "去掉 F 与 B，粒粒清澈协和，民谣/乡村/流行加花神器", TonicPitch: 0, ScaleId: "major_pent")
                    ]),

                new("听辨五声里的“甜味色彩音”：2 音与 6 音",
                    "在五声音阶 5 颗音里，`1-3-5` 负责稳稳扎根，而 `2` 和 `6` 负责把旋律唱得温柔有味道——民谣加花里最爱在 3 弦、2 弦上做 `5→6` 或 `2→3` 的击弦装饰！",
                    0, "major_pent", true, "G", true,
                    KeyFormula: "五声加花黄金动作：2→3 击弦滑音 · 5→6 甜味悬停 · 落脚回到 1 / 3 / 5",
                    PreferredLabelMode: FretboardLabelMode.ScaleDegree,
                    Quiz: new("🎯 随堂闯关：大调五声音阶由 1-2-3-5-6 组成。请在上方 C 大调五声指板中点击找出甜美的『6 音（A）』！",
                        TargetPitchClass: 9,
                        SuccessMessage: "漂亮！6 音（A）是大调五声里最有民谣歌唱感的一颗色彩音！"))
            ],
            PracticeDrillId: "u1_box_pent",
            Tier: TheoryLessonTier.Advanced,
            Glossary:
            [
                new("大调五声音阶", "Major Pentatonic Scale", "抽掉 4 级和 7 级后剩余的 1-2-3-5-6 五音阶，零半音冲突，怎么弹都不容易跑调。"),
                new("避用音", "Avoid Note", "在当前和弦上长停会产生刺耳小二度摩擦的音（如大三和弦上的自然 4 级）。"),
                new("经过音", "Passing Tone", "不在重拍长时间停留、只用来平滑连接两个稳定音的过渡音符。"),
                new("解决", "Resolution", "把不稳定的紧张音符顺着半音或全音落回协和稳定音（如 4→3、7→1）的过程。")
            ]),

        new("u3_08_relative_minor", "🔥 进阶 · 五声音阶与关系大小调", "16",
            "偷懒神技「关系大小调」：为什么背 5 套图 = 学会 10 套？",
            "不背第二套指型！只换落脚重心，一套手型同时通吃大调与小调",
            [
                new("退 3 品找“亲兄妹”：大调的 6 级就是关系小调主音",
                    "**C 自然大调（C D E F G A B）**与 **A 自然小调（A B C D E F G）**用的完完全全是同一批音！\n在吉他指板上，任意大调根音**往琴头方向退 3 品**（第 6 级 La），就是它的关系小调主音（例如 `C↔Am`、`G↔Em`、`D↔Bm`、`F↔Dm`）。",
                    0, "major", true, "G", false,
                    KeyFormula: "关系小调主音 = 大调主音往琴头退 3 品（第 6 级） · 常用对：C↔Am · G↔Em · D↔Bm · F↔Dm",
                    PreferredLabelMode: FretboardLabelMode.NoteName,
                    Overlay: new(
                        MinVisibleFret: 4,
                        MaxVisibleFret: 9,
                        Arrows:
                        [
                            new(0, 8, 0, 5, "退3品 (C→A)", "#7C3AED", Curved: true)
                        ],
                        HideOutOfFocusNotes: false,
                        BannerHint: "👀 6 弦 8 品(C) 往左退 3 品 = 6 弦 5 品(A)：C 大调与 A 小调共享全部音")),

                new("手型一模一样，为什么听起来一个阳光、一个忧伤？",
                    "盯紧上方 5–8 品的薰衣草紫框：同一套按法（6弦 5-8、5弦 5-7、4弦 5-7...），如果你垫 C 和弦并围绕 `C-E-G` 起止，它就是阳光的 **C 大调五声**；如果你垫 Am 和弦并围绕 `A-C-E（6弦5品/4弦7品）` 起止，所有圆点位置一毫米没变，唯独橙色根音环跳到了 A，听感瞬间变成酷炫忧伤的 **A 小调五声第 1 把位**！",
                    9, "minor_pent", true, "G", true, HighlightChord: "Am",
                    KeyFormula: "小调五声 = 1 - b3 - 4 - 5 - b7（与关系大调五声 1-2-3-5-6 指板坐标 100% 重合，仅重心不同！）",
                    PreferredLabelMode: FretboardLabelMode.ScaleDegree,
                    CompareItems:
                    [
                        new("垫 C 和弦 · C 大调重心", "以 C 为家，同指型听起来温暖田园", ChordSymbol: "C", TonicPitch: 0, ScaleId: "major_pent"),
                        new("垫 Am 和弦 · A 小调重心", "以 6 弦 5 品 A 为家，同一套手型瞬间变为摇滚抒情小调！", ChordSymbol: "Am", TonicPitch: 9, ScaleId: "minor_pent")
                    ]),

                new("背图偷懒终极红利：学会 5 套把位 = 掌握 24 个大小调！",
                    "这意味着你只要练熟 CAGED 五块五声拼图，就自动同时学会了全部 12 个大调 + 全部 12 个关系小调！弹小调歌曲时，既可以直接选小调音阶看 `1 b3 4 5 b7`，也能在脑中借关系大调一眼定位整根指板。",
                    9, "minor_pent", true, "ALL", true,
                    KeyFormula: "记忆减负定律：练熟 5 个把位 = 同时通吃 12 大调 + 12 关系小调！",
                    PreferredLabelMode: FretboardLabelMode.NoteName,
                    Quiz: new("🎯 随堂闯关：如果一首歌是 G 大调，它的关系小调主音（往琴头退 3 品 / 第 6 级）是谁？请在指板上点击找出这颗音（E）！",
                        TargetPitchClass: 4,
                        SuccessMessage: "完全正确！G 往左退 3 品正是 E——所以 G 大调与 Em 小调共用全套顺阶和弦与音阶指型！"))
            ],
            PracticeDrillId: "u1_slide_mpent",
            PracticeProgressionId: "minor_6415",
            Tier: TheoryLessonTier.Advanced,
            Glossary:
            [
                new("关系大小调", "Relative Major & Minor", "共享完全相同的 7 颗组成音、但分别以第 1 级和第 6 级作为主音重心的一对大小调（如 C 与 Am）。"),
                new("自然小调", "Natural Minor Scale", "公式为 1-2-b3-4-5-b6-b7 的七声音阶，比大调多了 b3/b6/b7 三颗忧郁音。"),
                new("小调五声音阶", "Minor Pentatonic Scale", "公式为 1-b3-4-5-b7，摇滚、流行与蓝调电吉他 Solo 使用率第一的万能音阶。")
            ]),

        new("u4_11_caged_core", "🔥 进阶 · CAGED 五色拼图与靶向即兴", "17",
            "CAGED 五色拼图全景：5 个开放和弦如何铺满整根琴颈？",
            "看懂为什么偏偏是 C-A-G-E-D 这五个字母，彻底打通 0–17 品把位隔阂",
            [
                new("为什么叫 CAGED，不叫 BDFGA？",
                    "在吉他开放把位（0–3品）里，只有 **C、A、G、E、D** 这 5 个大三和弦不用大横按就能完整弹出开放骨架（B 和 F 本质是平移后的 A 形和 E 形）！\n把这 5 个开放模具顺着琴颈往高把位无缝拼接，就构成了覆盖 0–17 品的 5 块积木拼图。",
                    0, "major_pent", true, "ALL", false,
                    KeyFormula: "CAGED 本质 = 5 个开放和弦模具（食指充当移动琴枕）在整根琴颈上的无限循环拼接",
                    PreferredLabelMode: FretboardLabelMode.ScaleDegree),

                new("咬合铁律：前一块的右边，永远等于下一块的左边！",
                    "看上方 5 种颜色的轮廓框：橄榄绿 **C 形**的右侧音列，分毫不差就是樱桃粉 **A 形**的左侧音列；A 形右边咬着薰衣草紫 **G 形**；G 形右边咬着钴蓝 **E 形**；E 形右边咬着青碧 **D 形**；到了 12 品后 D 形右边又接回高八度 C 形！",
                    0, "major_pent", true, "ALL", true,
                    KeyFormula: "永久循环顺序（换任何调永远不变！）：C → A → G → E → D → C → A ...",
                    PreferredLabelMode: FretboardLabelMode.ScaleDegree),

                new("点按顶栏彩色徽章：单块放大深挖 & 全指板鸟瞰",
                    "点击指板正上方的彩色 `C形 / A形 / G形 / E形 / D形` 徽章（或本课底部五把位速览卡），可以单独聚焦某块把位，再点一次恢复全景。记住定位口诀：5 弦找根音左 C 右 A，6 弦找根音左 G 右 E！",
                    0, "major_pent", true, "ALL", true,
                    KeyFormula: "秒定位秘诀：5 弦根音左 C 右 A · 6 弦根音左 G 右 E · 4 弦根音向右是 D 形！",
                    PreferredLabelMode: FretboardLabelMode.NoteName,
                    Quiz: new("🎯 随堂闯关：在 C 大调中，6 弦 8 品是核心锚点根音 C（左接 G 形、右接 E 形）。请点击上方指板「6 弦 8 品」亲自听听这颗锚点！",
                        TargetPitchClass: 0, RequiredStringIdx: 0, MinFret: 7, MaxFret: 9,
                        SuccessMessage: "定位精准！6 弦 8 品往左铺开就是 G 形（5–8品），往右铺开就是 E 形（8–10品）！"))
            ],
            Tier: TheoryLessonTier.Advanced,
            Glossary:
            [
                new("CAGED 系统", "CAGED System", "用 C、A、G、E、D 五个开放和弦模具首尾咬合，把整根吉他指板串成完整地图的导航体系。"),
                new("把位 / 音阶框", "Position / Scale Box", "左手在连续 4～5 品范围内无需大幅移动即可弹完的纵向音阶区域。"),
                new("开放和弦模具", "Open Chord Shapes", "位于 0–3 品的 C/A/G/E/D 基础手型，向高把位平移后即是各把位隐藏的和弦骨架。")
            ]),

        new("u4_12_caged_five_shapes", "🔥 进阶 · CAGED 五色拼图与靶向即兴", "18",
            "CAGED 五大把位逐块拆解：和弦骨架就藏在音阶里",
            "逐块吃透 C / A / G / E / D 五块的根音弦、隐藏和弦与加花甜点区",
            [
                new("① C 形把位（C 调 0–3 品 · 根音在 5 弦与 2 弦）",
                    "看上方橄榄绿框：橙色根音 1 与紫/绿内音 3、5 围成的正是开放 C 和弦（x32010）！移到高把位时，用无名指踩住 5 弦根音、食指躺平按 3/2 弦，非常适合做清脆的民谣击勾弦加花（4 弦 0→2 品、2 弦 1→3 品）。",
                    0, "major_pent", true, "C", true, HighlightChord: "C",
                    KeyFormula: "C 形锚点：主根音在 5 弦（无名指/小指侧）+ 副根音在 2 弦（食指侧）",
                    PreferredLabelMode: FretboardLabelMode.ScaleDegree),

                new("② A 形把位（C 调 3–5 品 · 7 声音阶下延展至 2–6 品）",
                    "樱桃粉框：与左侧 C 形共用 5 弦 3 品根音，手掌向右展开，里面藏着五弦根音大横按（x35553）！它的 4/3/2 弦同一品刚好是 5-1-3 三和弦小横按，伴奏切音极其干脆。（切换到七声音阶时，A 形自动向左右微伸 1 品补全 7 音 B 与 4 音 F，零漏音！）",
                    0, "major_pent", true, "A", true,
                    KeyFormula: "A 形锚点：主根音在 5 弦（食指侧）+ 副根音在 3 弦（无名指侧 +2 品八度）",
                    PreferredLabelMode: FretboardLabelMode.ScaleDegree),

                new("③ G 形把位（C 调 5–8 品 · 吉他手最熟的国民第一指型！）",
                    "薰衣草紫框：全横按 G 形完整 6 弦较难按，实战通常只抓中间 432 弦同品小横按（xx5558）；但它的五声音阶框（6弦5-8、5弦5-7、4弦5-7、3弦5-7、2弦5-8、1弦5-8）正是天下吉他手背得最滚瓜烂熟的黄金指型！",
                    0, "major_pent", true, "G", true,
                    KeyFormula: "G 形锚点：主根音在 6 弦与 1 弦（小指侧）+ 副根音在 3 弦（食指小横按）",
                    PreferredLabelMode: FretboardLabelMode.ScaleDegree),

                new("④ E 形把位（C 调 7–10 品 · 六弦大横按主阵地）",
                    "钴蓝框：以 6 弦 8 品为食指根音，里面藏着最经典的 E 形大横按 C 和弦（8-10-10-9-8-8）！在电吉他与木吉他高把位编配中，取它的 4-3-2-1 弦高音小四弦（xx-10-9-8-8）既省力又清亮穿透。",
                    0, "major_pent", true, "E", true,
                    KeyFormula: "E 形锚点：主根音在 6 弦与 1 弦（食指横按）+ 副根音在 4 弦（无名指 +2 品）",
                    PreferredLabelMode: FretboardLabelMode.ScaleDegree),

                new("⑤ D 形把位（C 调 10–13 品 · 高音晶莹区闭环）",
                    "青碧框：以 4 弦 10 品为食指根音，把开放 D 和弦（xx0232）平移到高把位变成（xx-10-12-13-12）！再往右迈一步，12–15 品就完美接回了高八度 C 形，整根琴颈正式闭环！",
                    0, "major_pent", true, "D", true,
                    KeyFormula: "D 形锚点：主根音在 4 弦（食指）+ 副根音在 2 弦（无名指/小指 +3 品，因跨 B 弦补偿！）",
                    PreferredLabelMode: FretboardLabelMode.ScaleDegree)
            ],
            PracticeDrillId: "u1_slide_majpent",
            Tier: TheoryLessonTier.Advanced,
            Glossary:
            [
                new("和弦骨架 / 和弦内音", "Chord Skeleton / Chord Tones", "藏在音阶把位内部、构成当前和弦的 1-3-5(-7) 核心按点，是即兴与加花的锚点。"),
                new("小横按", "Mini-Barre / Partial Barre", "用食指或无名指只横压 2～3 根相邻琴弦（如 A 形 432 弦同品），比六弦全横按更灵巧。"),
                new("把位伸展", "Position Stretch", "弹奏七声音阶时食指或小指向外微伸 1 品补全 4/7 级音，使单个把位不漏音。")
            ]),

        new("u4_13_minor_caged", "🔥 进阶 · CAGED 五色拼图与靶向即兴", "19",
            "小调 CAGED 实战三剑客（Am / Em / Dm 形）与 1 品变形",
            "把大三音退 1 品，掌握小调高把位伴奏与 Solo 最顺手的三大黄金手型",
            [
                new("小调实战 95% 只靠『Em · Am · Dm』三剑客",
                    "理论上小调也有 Cm-Am-Gm-Em-Dm 五个手型，但 Cm 形与 Gm 形按起来反人类，职业吉他手 95% 的小调高把位伴奏都靠最顺手的 **`Em 形（6弦根音横按）`、`Am 形（5弦根音横按）`、`Dm 形（4弦高音簇）`** 完成！",
                    9, "minor_pent", true, "ALL", false, HighlightChord: "Am",
                    KeyFormula: "小调高把位主力：6 弦找根音按 Em 形 · 5 弦找根音按 Am 形 · 4 弦高音点缀按 Dm 形",
                    PreferredLabelMode: FretboardLabelMode.ScaleDegree),

                new("为什么 A 小调五声第 1 把位标着『G 形』？",
                    "看上方 A 小调 5–8 品的薰衣草紫框：它标着 `G 形`，是因为 A 小调与 C 大调同源（5–8 品正是 C 大调 G 形），同时它正中央完美框住了 **5 品 Em 形 Am 横按（577555）**！把和弦高音与五声框叠在一起看，一秒通透。",
                    9, "minor_pent", true, "G", true, HighlightChord: "Am",
                    KeyFormula: "同把位对照：6 弦食指小调横按（Em 手型，如 5 品 Am）完美嵌在小调五声第 1 把位正中央！",
                    PreferredLabelMode: FretboardLabelMode.ScaleDegree,
                    CompareItems:
                    [
                        new("Am 开放把位 (Am形 · 0-3品)", "5弦空弦根音，温暖木吉他分解首选", ChordSymbol: "Am"),
                        new("Am 五品横按 (Em形 · 5-8品)", "6弦5品根音，完美重合 5-8 品黄金 Solo 把位", ChordSymbol: "Am")
                    ]),

                new("同主音大小调原地变形：只动 3 弦这 1 品！",
                    "在同一个 5–8 品把位里，从 **A 大调（E 形横按 577655）**切到 **A 小调（Em 形横按 577555）**，仅仅只是松开中指，让 3 弦 6 品的大三音 `C#` 退 1 品变成 5 品的小三音 `C`！看上方 3 弦那根橙色退 1 品箭头，记住这 1 品之差，转调借用信手拈来。",
                    9, "minor_pent", true, "G", false,
                    KeyFormula: "同主音大小调原地变形：根音 R 与五音 5 不动，仅把大三音 (3) 往琴头退 1 品变为小三音 (b3)！",
                    PreferredLabelMode: FretboardLabelMode.NoteName,
                    Overlay: new(
                        MinVisibleFret: 4,
                        MaxVisibleFret: 9,
                        Arrows:
                        [
                            new(3, 6, 3, 5, "3→b3 退1品", "#EA580C", Curved: true)
                        ],
                        HideOutOfFocusNotes: false,
                        BannerHint: "👀 5–8 品：3 弦 6 品(C#) 退 1 品到 5 品(C)，A 大横按原地变 Am！"),
                    Quiz: new("🎯 随堂闯关：当前是 A 小调（根音 A、小三音 C、五音 E）。请在 5–8 品把位内点击任意一颗小三音『C』！",
                        TargetPitchClass: 0, MinFret: 5, MaxFret: 8,
                        SuccessMessage: "太棒了！无论是 6 弦 8 品还是 3 弦 5 品，都是决定 Am 忧郁色彩的小三音 C！"))
            ],
            PracticeChordSymbol: "Am7",
            Tier: TheoryLessonTier.Advanced,
            Glossary:
            [
                new("小调 CAGED 指型", "Minor CAGED Shapes", "将大调 CAGED 模具中的大三音全降半音得到的小调高把位骨架，实战主力为 Em/Am/Dm 三形。"),
                new("同主音大小调", "Parallel Major & Minor", "主音相同、但一明一暗的一对大小调（如 A 大调与 A 小调），和弦只差三音 1 品。"),
                new("三弦组三和弦", "Triad Inversions on String Sets", "只用 1-2-3 弦或 2-3-4 弦弹出的紧排三音和弦转位，电吉他与乐队编配极度清透。")
            ]),

        new("u4_14_caged_transpose_target", "🔥 进阶 · CAGED 五色拼图与靶向即兴", "20",
            "告别“爬音阶机器”：同一把位踩准当拍靶向内音（1-3-5）",
            "换调如平移积木，换和弦不换把位——揭秘职业乐手 Solo 好听的核心",
            [
                new("整条彩带平移：从 C 大调推到 G 大调与任意 12 调",
                    "看上方指板切到 G 大调：`C→A→G→E→D` 的五色咬合顺序丝毫未变，仅仅是整条拼图顺移，让 0–3 品刚好落在了 G 形（开放 G 和弦）！无论乐队喊出什么调，先在 6/5 弦钉住一颗根音，五块地图瞬间自动展开。",
                    7, "major_pent", true, "ALL", true, HighlightChord: "G",
                    KeyFormula: "全调通吃法则：调号变了，C→A→G→E→D 的前后邻居顺序永远不变！",
                    PreferredLabelMode: FretboardLabelMode.ScaleDegree),

                new("为什么你弹五声像做广播体操？因为没盯紧“当拍靶向音”！",
                    "很多琴友背熟了指型，Solo 却干瘪乏味，原因只有一个：不管背景伴奏换成了什么和弦，手指都在机械上下爬同一条音阶！\n真正好听的旋律，会在和弦切换瞬间把长音落脚点精准踩在 **『当拍和弦的 1 / 3 / 5 内音（Target Notes）』** 上！",
                    7, "major_pent", true, "G", true, HighlightChord: "G",
                    KeyFormula: "即兴黄金定律：『拍间经过用音阶音（2/4/6/7），长音落脚盯死当拍和弦内音（1/3/5）』",
                    PreferredLabelMode: FretboardLabelMode.ScaleDegree),

                new("终极空间掌控：死锁 5–8 品，原地切换 G / Em / C / D！",
                    "高手不需要满指板乱窜！哪怕左手死锁在 **5–8 品**窗口不动，里面同时躺着 `G / Em / C / D` 全部和弦的就近转位内音与壳和弦（R-3-7）——点下方四颗对比按钮，看看手腕不动的情况下，指板内音是如何就近平滑衔接（声部连接）的！",
                    7, "major", true, "E", false, HighlightChord: "C",
                    KeyFormula: "任何 4 品窗口内，都同时躺着全调和弦的就近转位内音——最小位移衔接才是最丝滑的声部连接！",
                    PreferredLabelMode: FretboardLabelMode.ScaleDegree,
                    CompareItems:
                    [
                        new("G 和弦内音 (G-B-D)", "在 5-8 品内锚定 G、B、D", ChordSymbol: "G"),
                        new("Em 和弦内音 (E-G-B)", "手腕不动，重心滑向 5 弦 7 品 E，情绪瞬间转深沉", ChordSymbol: "Em"),
                        new("C 和弦内音 (C-E-G)", "仍在同一把位（5弦7品E、4弦5品G、3弦5品C）无缝衔接！", ChordSymbol: "C"),
                        new("D 和弦内音 (D-F#-A)", "落向 3 弦 7 品 D 或 2 弦 7 品 F#，制造强烈回归推力！", ChordSymbol: "D")
                    ],
                    Overlay: new(
                        MinVisibleFret: 4,
                        MaxVisibleFret: 9,
                        HideOutOfFocusNotes: false,
                        BannerHint: "👀 锁住 5–8 品窗口：连点下方 G / Em / C / D，观察就近内音衔接"))
            ],
            PracticeDrillId: "u5_58_cof_pent",
            PracticeProgressionId: "pop_1645",
            Tier: TheoryLessonTier.Advanced,
            Glossary:
            [
                new("靶向音", "Target Notes", "即兴 Solo 时在强拍或乐句结尾刻意瞄准落脚的当拍和弦内音（尤其是三音和根音）。"),
                new("和弦内音即兴", "Playing the Changes", "旋律线条随背景和弦变化而勾勒出每个和弦的特征内音，听起来有明确叙事感。"),
                new("声部连接", "Voice Leading", "相邻两个和弦切换时，让各声部以最小半音/全音位移平滑过渡的编配艺术。"),
                new("壳和弦", "Shell Voicings (R-3-7)", "省去五音、只保留根音 + 三音 + 七音的三指精简爵士/流行伴奏把位。")
            ]),

        // ═══════════════════════════════════════════════════════════════════════════
        // ⚡ 第四阶 · 高级（编曲色彩、离调与现代速弹 · 21–28 课）
        // ═══════════════════════════════════════════════════════════════════════════
        new("u6_18_harmonic_function", "⚡ 高级 · 和声功能、蓝调与离调借用", "21",
            "和声情绪的“家 · 旅途 · 悬崖”：解码金曲走向与和弦代班",
            "搞懂 T-S-D 和声功能推拉与同功能替换，看穿 4536251 和阻碍终止剧本",
            [
                new("把 7 个顺阶和弦分成三大职能部门：家 · 旅途 · 悬崖",
                    "别把 7 个和弦当成 7 个孤立符号，它们其实只干三件事：\n① **主功能 T（Tonic：`I · vi · iii`）**——稳定如『家』，适合开头与收尾；\n② **下属功能 S（Subdominant：`IV · ii`）**——离开家门向远方『展开旅途』；\n③ **属功能 D（Dominant：`V/V7 · vii°`）**——情绪推上『悬崖顶点』，强烈渴望跳回主和弦回家！",
                    0, "major", false, "", false, HighlightChord: "C",
                    KeyFormula: "经典和声叙事闭环：T（稳定出发：I/vi） → S（展开铺垫：IV/ii） → D（高潮悬念：V7） → T（圆满回家：I）",
                    PreferredLabelMode: FretboardLabelMode.ScaleDegree),

                new("同部门自由代班：为什么 Dm7 能替 F，Am 能替 C？",
                    "比对组成音就知道秘密：`F (F-A-C)` 与 `Dm7 (D-F-A-C)` 有 **3 个音完全重合**！`C (C-E-G)` 与 `Am7 (A-C-E-G)` 也有 **3 个音完全重合**！\n所以伴奏嫌单调时，可以用同部门和弦自由代班；结尾原本该 `G7 → C`（正格终止）时故意拐进同属 T 组的 `Am`（阻碍终止），立刻制造意犹未尽的反转！",
                    0, "major", false, "", false, HighlightChord: "Dm7",
                    KeyFormula: "同功能代理替换表：T 组【I ↔ vi ↔ iii】 · S 组【IV ↔ ii】 · D 组【V7 ↔ vii°】",
                    PreferredLabelMode: FretboardLabelMode.NoteName,
                    CompareItems:
                    [
                        new("正格终止 G7 → C", "V7 直接回到 I 级，坚定圆满地画上句号", ChordSymbol: "C"),
                        new("阻碍终止 G7 → Am", "V7 故意拐进同属 T 组的 vi 级 Am，制造意犹未尽的反转！", ChordSymbol: "Am")
                    ],
                    Overlay: new(
                        MinVisibleFret: 0,
                        MaxVisibleFret: 5,
                        PulsePitchClasses: [5, 9, 0],
                        HideOutOfFocusNotes: false,
                        BannerHint: "👀 金色光环标出 F 与 Dm7 完全重合的 3 颗共享音：F · A · C")),

                new("解码华语黄金套路 4-5-3-6-2-5-1 与 2-5-1",
                    "现在再看抒情神级走向 **`4 - 5 - 3 - 6 - 2 - 5 - 1（F-G-Em-Am-Dm-G-C）`**：开头 `IV→V` 本想回 `I`，却故意用 `iii→vi` 接住延续情绪，最后再用最经典的 **`ii(S) → V7(D) → I(T)`** 稳稳落地！点下方直接送入进行台跟弹！",
                    0, "major", false, "", false, HighlightChord: "G",
                    KeyFormula: "万能金曲密码：1-5-6-4（T-D-T-S） · 2-5-1（S-D-T 黄金解决） · 4-5-3-6-2-5-1（抒情大满贯）",
                    PreferredLabelMode: FretboardLabelMode.ScaleDegree)
            ],
            PracticeProgressionId: "ballad_4536251",
            Tier: TheoryLessonTier.Master,
            Glossary:
            [
                new("和声功能", "Harmonic Function (T / S / D)", "按稳定(T 主)、展开(S 下属)、紧张(D 属)划分和弦情绪角色的底层逻辑。"),
                new("同功能代理替换", "Functional Substitution", "用共享音多、功能相同的和弦互相替换（如 Dm7 替 F、Am7 替 C）来丰富编曲。"),
                new("正格终止 / 阻碍终止", "Authentic / Deceptive Cadence", "V→I 圆满收尾叫正格终止；V 故意拐进 vi 制造反转延续感叫阻碍终止。")
            ]),

        new("u6_19_circle_of_fifths", "⚡ 高级 · 和声功能、蓝调与离调借用", "22",
            "五度圈与四度圈：吉他手的瑞士军刀",
            "一张圆盘同时算清 12 调升降号、6 个顺阶和弦抱团规律与逆五度解决链",
            [
                new("顺时针五度升（#），逆时针四度降（b）",
                    "从 12 点钟的 C（0 升降）出发：顺时针每次跨一个纯五度 **`C → G → D → A → E → B → F#`**，调号依次多 1 个 `#` 号（G调1#、D调2#、A调3#、E调4#）；\n逆时针每次跨一个纯四度 **`C → F → Bb → Eb → Ab → Db`**，依次多 1 个 `b` 号！",
                    7, "major", false, "", false,
                    KeyFormula: "顺五度升号：C - G(1#) - D(2#) - A(3#) - E(4#) - B(5#) · 逆五度降号：C - F(1b) - Bb(2b) - Eb(3b) - Ab(4b)",
                    PreferredLabelMode: FretboardLabelMode.NoteName),

                new("三邻格秒查 6 兄弟：左邻 = 4 级，中心 = 1 级，右邻 = 5 级！",
                    "在五度圈上随便挑一个大调主音（比如 C）：**左邻就是下属 4 级（F），右邻就是属 5 级（G）**，紧贴这三格内圈的三个关系小调（Dm、Am、Em）恰好就是 `2 / 6 / 3` 级小和弦！一个扇区直接框出全调 6 个常用和弦！",
                    0, "major", false, "", false, HighlightChord: "F",
                    KeyFormula: "五度圈三邻格速查法：【左邻 = IV 级】 — 【中心 = I 级】 — 【右邻 = V 级】（如 G 调左 C 右 D！）",
                    PreferredLabelMode: FretboardLabelMode.NoteName),

                new("为什么流行与爵士总爱逆时针走（3-6-2-5-1）？",
                    "因为最强的 `V → I` 解决（如 G→C）本身就是在五度圈上逆时针走一格！把链条拉长：**`Em(iii) → Am(vi) → Dm(ii) → G7(V) → C(I)`**，每一步都是向下走纯五度（向上走纯四度），听起来像多米诺骨牌一样丝滑必然！",
                    0, "major", false, "", false, HighlightChord: "Am",
                    KeyFormula: "五度下行黄金链：iii(Em) → vi(Am) → ii(Dm) → V(G7) → I(C)",
                    PreferredLabelMode: FretboardLabelMode.NoteName,
                    Overlay: new(
                        VisibleStrings: [0, 1],
                        MinVisibleFret: 3,
                        MaxVisibleFret: 8,
                        Arrows:
                        [
                            new(1, 7, 0, 5, "E→A", "#2F6B48", Curved: false),
                            new(0, 5, 1, 5, "A→D", "#2563EB", Curved: false),
                            new(1, 5, 0, 3, "D→G", "#7C3AED", Curved: false),
                            new(0, 3, 1, 3, "G→C", "#EA580C", Curved: false)
                        ],
                        HideOutOfFocusNotes: false,
                        BannerHint: "👀 6/5 弦 3–7 品内走完 Em→Am→Dm→G→C 逆五度链！"),
                    Quiz: new("🎯 随堂闯关：用『左 IV · 中心 I · 右 V』法则口算：D 大调顺时针右邻的『属和弦 V 级』根音是谁？请在指板上点击它（A）！",
                        TargetPitchClass: 9,
                        SuccessMessage: "秒算成功！D 调左邻是 G(IV)、中心是 D(I)、右邻正是 A(V)——所以 D 调三大件就是 D-G-A！"))
            ],
            PracticeDrillId: "u5_60_cof5_pent",
            Tier: TheoryLessonTier.Master,
            Glossary:
            [
                new("五度圈 / 四度圈", "Circle of Fifths / Fourths", "把 12 个调按纯五度顺时针排成一圈的乐理罗盘，可一秒查调号、顺阶和弦与转调路径。"),
                new("调号", "Key Signature", "标识一个调包含哪几个升号(#)或降号(b)的记号组合（如 G 调 1 个 #F）。"),
                new("五度下行进行", "Cycle of Fifths Progression", "根音连续按逆五度（上行纯四度）推进的经典和声链条，如 iii→vi→ii→V→I。")
            ]),

        new("u3_09_blues_note", "⚡ 高级 · 和声功能、蓝调与离调借用", "23",
            "布鲁斯蓝调音（b5 与 b3→3）：路过即灵魂的哭腔密码",
            "在五声音阶里点入一颗魔鬼半音，瞬间解锁 Blues、摇滚与流行加花味道",
            [
                new("小调 Blues 音阶：在 4 与 5 之间塞入『b5』形成三连半音",
                    "看上方 A 小调 Blues 指板（5–8 品）：它在小调五声 `1 - b3 - 4 - 5 - b7` 的 4 音(D)与 5 音(E)正中间，塞入了一颗金色光环标出的降五音 **`b5（Eb，如 5 弦 6 品、3 弦 8 品）`**，形成 `4 - b5 - 5` 连续三半音的丝滑阶梯！",
                    9, "minor_blues", true, "G", false,
                    KeyFormula: "小调布鲁斯音阶 = 1 - b3 - 4 -【b5 蓝调音】- 5 - b7（共 6 个音）",
                    PreferredLabelMode: FretboardLabelMode.Interval,
                    Overlay: new(
                        MinVisibleFret: 4,
                        MaxVisibleFret: 9,
                        PulseIntervals: [6],
                        Arrows:
                        [
                            new(3, 7, 3, 8, "4→b5", "#A855F7", Curved: true),
                            new(3, 8, 3, 9, "b5→5", "#2F6B48", Curved: true)
                        ],
                        HideOutOfFocusNotes: false,
                        BannerHint: "👀 金色光环标出蓝调音 b5：3 弦 7→8→9 品形成 4-b5-5 灵魂阶梯")),

                new("蓝调音铁律：『路过即惊艳，久留变车祸』",
                    "`b5` 与根音构成极不稳定的三全音——千万别在重拍上死死停在 `b5` 不动！\n正确玩法是：从 4 音半音推弦或滑音经过 `b5` 冲向 5 音（`4→b5→5`），或下行从 `5→b5→4→b3→1` 顺滑带过，或者把 `b3` 微推 1/4 音制造黑人吉他手沧桑哭腔！",
                    9, "minor_blues", true, "G", false, HighlightChord: "A7",
                    KeyFormula: "经典蓝调连复段：5 → b5(滑) → 4 → b3(微推) → 1 · 3 弦 7 品推半音摸 b5 再回落！",
                    PreferredLabelMode: FretboardLabelMode.Interval,
                    CompareItems:
                    [
                        new("A 小调五声（纯净版）", "干脆利落，但少了半音摩擦的泥土腥辣味", TonicPitch: 9, ScaleId: "minor_pent"),
                        new("A 小调 Blues（加 b5）", "多了 Eb 蓝调经过音，立刻带出浓郁 Blues 哭腔！", TonicPitch: 9, ScaleId: "minor_blues"),
                        new("A 大调 Blues（加 b3）", "在大调五声 2 与 3 之间加入 b3→3 滑音，轻快俏皮的乡村爵士味", TonicPitch: 9, ScaleId: "major_blues")
                    ],
                    Overlay: new(
                        MinVisibleFret: 4,
                        MaxVisibleFret: 9,
                        PulseIntervals: [6],
                        HideOutOfFocusNotes: false,
                        BannerHint: "👀 对比纯净五声 vs 小调 Blues vs 大调 Blues 的情绪差异")),

                new("大调 Blues 的甜辣秘方：从 b3 蹭滑进大三音 3",
                    "除了忧郁小调，欢快曲风常用 **`大调 Blues（1 - 2 - b3 - 3 - 5 - 6）`**：每次弹到大三音 `3` 之前，故意先在低半音 `b3` 上蹭一下滑过去（`b3 → 3`），哪怕在普通民谣弹唱的 C 和弦、G 和弦空隙加这一招，老手味直接拉满！",
                    0, "major_blues", true, "C", false, HighlightChord: "C7",
                    KeyFormula: "大调 Blues = 1 - 2 -【b3→3 滑音】- 5 - 6（与关系小调 Blues 同样 100% 同音同指型！）",
                    PreferredLabelMode: FretboardLabelMode.Interval,
                    Overlay: new(
                        MinVisibleFret: 0,
                        MaxVisibleFret: 5,
                        PulseIntervals: [3],
                        HideOutOfFocusNotes: false,
                        BannerHint: "🎯 金色光环标出 C 大调 Blues 的 b3（Eb/D#）：点击找出它！"),
                    Quiz: new("🎯 随堂闯关：在 A 小调 Blues（或 C 大调 Blues）里，那颗灵魂蓝调音是『Eb / D#』。请在指板上点击找出它！",
                        TargetPitchClass: 3,
                        SuccessMessage: "稳准狠！Eb/D# 正是 A 小调的 b5 蓝调音（也是 C 大调 Blues 滑向 E 的 b3 甜味音）！"))
            ],
            PracticeProgressionId: "blues_12",
            Tier: TheoryLessonTier.Master,
            Glossary:
            [
                new("蓝调音", "Blue Note (b5 / #4)", "插入在五声音阶 4 与 5 之间（或大调 2 与 3 之间）的半音经过音，制造布鲁斯哭腔。"),
                new("大/小调布鲁斯音阶", "Major / Minor Blues Scale", "在五声音阶基础上加入 1 颗蓝调音形成的六声音阶，摇滚与蓝调即兴必备。"),
                new("微推弦", "Quarter-Tone Bend", "把 b3 等音故意只往上推约四分之一音（不到半音）的蓝调专属表达手法。")
            ]),

        new("u7_21_secondary_dominants", "⚡ 高级 · 和声功能、蓝调与离调借用", "24",
            "副属和弦（E7→Am / C7→F）：给配角和弦配一个助跑引擎",
            "揭秘 C 调歌里为什么突然蹦出 E7、D7、A7、C7，一招制造副歌揪心高潮",
            [
                new("什么是副属和弦？给配角和弦也配一位专属保镖 V7！",
                    "原本调内只有老大 `C` 拥有专属属七推进器 `G7（V7→I）`。如果接下来要进 6 级 `Am`，嫌普通 `Em→Am` 太温吞怎么办？\n临时把 `Am` 当作老大，借用它自己的五级属七 **`E7（E-G#-B-D）`** 狠狠推它一把——这个 `E7` 就叫 **`V7/vi（六级的副属和弦）`**！",
                    0, "major", false, "", false, HighlightChord: "E7",
                    KeyFormula: "副属和弦推导公式：想强烈推进目标和弦 X → 在 X 前面塞入『高纯五度的属七和弦』！",
                    PreferredLabelMode: FretboardLabelMode.NoteName,
                    Overlay: new(
                        MinVisibleFret: 0,
                        MaxVisibleFret: 4,
                        PulsePitchClasses: [8],
                        Arrows:
                        [
                            new(3, 0, 3, 1, "G→G# 导音!", "#DC2626", Curved: true),
                            new(3, 1, 3, 2, "G#→A 解决", "#2F6B48", Curved: true)
                        ],
                        HideOutOfFocusNotes: false,
                        BannerHint: "👀 3 弦三连箭头：0品(G) 升成 1品(G# 调外导音) → 半音直刺 2品(A)！")),

                new("华语与日系流行四大高频副属武器",
                    "记住 C 大调里最出彩的 4 颗调外副属炸弹：\n• **`E7 → Am（III7→vi）`**：瞬间揪心催泪（王菲/陈奕迅/久石让标配）；\n• **`C7 → F（I7→IV）`**：主歌进副歌前把主和弦 C 加个 b7 变 C7，气势瞬间抬升推入 F；\n• **`A7 → Dm7（VI7→ii）`** 与 **`D7 → G7（II7→V）`**：爵士与 R&B 连环推进器！",
                    0, "major", false, "", false, HighlightChord: "C7",
                    KeyFormula: "C 调四大副属速查：C7 → F(IV) · E7 → Am(vi) · A7 → Dm(ii) · D7 → G(V)",
                    PreferredLabelMode: FretboardLabelMode.NoteName,
                    CompareItems:
                    [
                        new("调内温顺 Em → Am", "含自然 G 音，平和但缺少戏剧冲突", ChordSymbol: "Em"),
                        new("副属催泪 E7 → Am", "3弦1品升成调外音 G#，半音直刺主音 A，情绪瞬间决堤！", ChordSymbol: "E7"),
                        new("立即落回 Am 感受解决", "听刚才 E7 里的 G# 是如何完美融化进 Am 的！", ChordSymbol: "Am")
                    ]),

                new("遇 E7 怎么即兴加花？精准命中那颗调外导音 G#！",
                    "当伴奏弹到 `E7` 时，C 大调原本的 `G` 音已经临时升成了 **`G#`**！此时在 Solo 或分解加花里临时启用 **A 和声小调**，精准点响这颗 `G#`（3 弦 1 品或 1 弦 4 品）再半音滑进 `A`，听众鸡皮疙瘩立刻起来！",
                    9, "harmonic_minor", false, "", false, HighlightChord: "E7",
                    KeyFormula: "副属 Solo 秘诀：E7 小节临时启用『A 和声小调（含 #7=G#）』，精准命中导音 G# → A！",
                    PreferredLabelMode: FretboardLabelMode.NoteName,
                    Overlay: new(
                        MinVisibleFret: 0,
                        MaxVisibleFret: 6,
                        PulsePitchClasses: [8],
                        HideOutOfFocusNotes: false,
                        BannerHint: "🎯 金色光环标出 A 和声小调的导音 G#：点击找出它！"),
                    Quiz: new("🎯 随堂闯关：E7 之所以比 Em 催泪十倍，全靠那颗调外大三音『G# / Ab』。请在上方指板点击找出任意一颗 G#/Ab 音！",
                        TargetPitchClass: 8,
                        SuccessMessage: "灵魂命中！G# 往上走半音就是 Am 的根音 A，这就是和声小调与副属和弦最迷人的张力！"))
            ],
            PracticeChordSymbol: "E7",
            CustomProgressionChords: "C,E7,Am,C7,F,D7,G7,C",
            Tier: TheoryLessonTier.Master,
            Glossary:
            [
                new("副属和弦", "Secondary Dominant (V7/X)", "临时向调内非主和弦（如 vi/IV/ii/V）借来它自己的属七和弦，制造强烈推进感。"),
                new("离调", "Tonicization", "在不彻底改变整首歌调号的前提下，短暂借用调外和弦把某个配角和弦当成临时主和弦。"),
                new("导音", "Leading Tone", "比目标主音低一个半音、具有极强向上倾向的音（如 E7 里的 G# 强烈想滑向 A）。"),
                new("和声小调", "Harmonic Minor Scale", "把自然小调第 7 级升高半音（1-2-b3-4-5-b6-7）得到的音阶，专为配属七 V7→i 而生。")
            ]),

        new("u7_22_modal_interchange", "⚡ 高级 · 和声功能、蓝调与离调借用", "25",
            "四级小借用（F→Fm→C）与史诗终止（bVI→bVII→I）",
            "学会向同主音小调借和弦，给编曲加上电影片尾字幕与动漫燃曲滤镜",
            [
                new("什么是调式互换？向“平行世界的自己”借色彩！",
                    "**C 大调**与 **C 自然小调（C D Eb F G Ab Bb）**共享同一个主音 C。写在大调里的歌，在副歌或结尾临时从 C 小调借一两个和弦过来用完再回 C 大调，学名叫 **`调式互换 / 同主音小调借用（Modal Interchange）`**！",
                    0, "natural_minor", false, "", false, HighlightChord: "Fm",
                    KeyFormula: "大调最常向同主音小调借用的三张王牌：四级小 iv(Fm) · 降六级 bVI(Ab) · 降七级 bVII(Bb)",
                    PreferredLabelMode: FretboardLabelMode.NoteName),

                new("催泪叹息杀手锏：四级大变四级小『F → Fm → C』",
                    "无数经典情歌（从 Beatles、Radiohead《Creep》到华语芭乐片尾）都在最后一句用 **`F → Fm → C`**！\n秘密全在上方 3 弦那条连续半音下坠的叹息线：**`3弦2品(A) → 1品(Ab，Fm借用音) → 0品(G，落回C)`**！先点下方三颗按钮，感受乌云涌上又温柔散开的释怀感。",
                    0, "major", false, "", false, HighlightChord: "Fm",
                    KeyFormula: "四级小半音内声部线（C调）：F（A 音） → Fm（降为 Ab 遗憾叹息） → C（落回 G 释怀收尾）",
                    PreferredLabelMode: FretboardLabelMode.NoteName,
                    CompareItems:
                    [
                        new("① 先听四级大 F", "温暖明亮的期待感（内含 3 弦 2 品 A 音）", ChordSymbol: "F"),
                        new("② 借用四级小 Fm", "A 音塌陷半音变成 3 弦 1 品 Ab，温柔的遗憾瞬间涌上！", ChordSymbol: "Fm"),
                        new("③ 回到主和弦 Cmaj7", "Ab 再落半音回到 3 弦 0 品 G，释然落幕", ChordSymbol: "Cmaj7")
                    ],
                    Overlay: new(
                        MinVisibleFret: 0,
                        MaxVisibleFret: 4,
                        PulsePitchClasses: [8],
                        Arrows:
                        [
                            new(3, 2, 3, 1, "A→Ab 叹息", "#DC2626", Curved: true),
                            new(3, 1, 3, 0, "Ab→G 释怀", "#2F6B48", Curved: true)
                        ],
                        HideOutOfFocusNotes: false,
                        BannerHint: "👀 3 弦半音叹息线：2品(A) → 1品(Ab 金环) → 0品(G)")),

                new("史诗通关进行：『bVI → bVII → I（Ab → Bb → C）』",
                    "游戏配乐、动漫燃曲与摇滚尾奏最爱的『史诗终止式』：不走普通 `Dm→G→C`，而是从同主音小调借来 **`Ab → Bb → C`**（G 调里则是 `Eb → F → G`），两个大三和弦连续全音上扬冲回主和弦，热血澎湃！",
                    0, "major", false, "", false, HighlightChord: "Bb",
                    KeyFormula: "史诗全音上扬终止式：bVI（大三） → bVII（大三） → I（大三）· 例：C 调为 Ab → Bb → C",
                    PreferredLabelMode: FretboardLabelMode.NoteName,
                    Overlay: new(
                        MinVisibleFret: 0,
                        MaxVisibleFret: 5,
                        PulsePitchClasses: [8],
                        HideOutOfFocusNotes: false,
                        BannerHint: "🎯 找找 F→Fm→C 叹息线里最催泪的借用音 Ab/G#！"),
                    Quiz: new("🎯 随堂闯关：在『F → Fm → C』叹息线（A → Ab → G）中，Fm 借来的关键离调音是『Ab / G#』。请在指板上点击找出它！",
                        TargetPitchClass: 8,
                        SuccessMessage: "太有乐感了！试着在吉他上连弹 3 弦 2 品(A) → 1 品(Ab) → 0 品(G)，就能亲耳听到这条经典叹息线！"))
            ],
            PracticeChordSymbol: "Fm",
            CustomProgressionChords: "C,E7,Am,C7,F,Fm,Cmaj7",
            Tier: TheoryLessonTier.Master,
            Glossary:
            [
                new("调式互换 / 借用和弦", "Modal Interchange / Borrowed Chords", "临时从同主音的另一种调式（如 C 大调向 C 小调）借来和弦制造色彩反差。"),
                new("四级小变格终止", "Minor Plagal Cadence (IV → iv → I)", "四级大三转四级小三再回主和弦（F→Fm→C），流行情歌最催泪的收尾配方。"),
                new("史诗终止 / 降六降七", "Backdoor / Mario Cadence (bVI→bVII→I)", "借用同主音小调的 bVI 与 bVII 连续全音上扬解决到 I 级，燃系与游戏配乐标配。"),
                new("半音内声部下行", "Chromatic Inner-Voice Line", "和弦内部某一根弦按半音一步步向下滑动（如 A→Ab→G）形成的精致织体线条。")
            ]),

        new("u3_10_modes", "⚡ 高级 · 教会调式与 3NPS 速弹双核", "26",
            "三大实战教会调式：用“单颗旋钮”秒懂 Dorian / Mixolydian / Lydian",
            "抛弃天书式死记硬背！固定主音只拧 1 颗特征音旋钮，立刻听懂三大调式",
            [
                new("调式防晕秘诀：固定同一主音，只看拧动了哪 1 颗旋钮！",
                    "很多教材讲『D Dorian 是从 D 弹到 D 的 C 大调』，结果弹出来满脑子还是 C 大调！真正大师级思维叫 **「平行对比法」**：全部固定同一个主音，把教会调式看成是在普通大/小调上 **只拧动了 1 颗色彩特征音旋钮**！",
                    9, "natural_minor", false, "", false, HighlightChord: "Am7",
                    KeyFormula: "平行调式记忆法：小调阵营看 6 级变化（Dorian） · 大调阵营看 7 级（Mixolydian）与 4 级（Lydian）",
                    PreferredLabelMode: FretboardLabelMode.Interval),

                new("① Dorian（多利亚）：最酷的明亮小调（把 b6 升成 6！）",
                    "自然小调（1-2-b3-4-5-b6-b7）里的 `b6` 很苦情；把它升高半音变成大六度 **`6`**（看上方金色脉冲圈出的 A Dorian 特征音 `F#`），立刻去掉悲情、变得时尚摩登！Santana、Pink Floyd 与 Funk 经典進行 `Am7 ↔ D7` 全靠这颗亮 6 音！",
                    9, "dorian", true, "G", false, HighlightChord: "Am7",
                    KeyFormula: "Dorian = 自然小调 + 亮 6 级（1-2-b3-4-5-【6】-b7） · 标志伴奏：im7 ↔ IV7（如 Am7 ↔ D7）",
                    PreferredLabelMode: FretboardLabelMode.Interval,
                    Overlay: new(
                        MinVisibleFret: 4,
                        MaxVisibleFret: 9,
                        PulseIntervals: [9],
                        HideOutOfFocusNotes: false,
                        BannerHint: "👀 金色脉冲标出 Dorian 唯一特征音「亮 6 级」：让小调瞬间摩登灵动！")),

                new("② Mixolydian（混合利底亚）：洒脱摇滚大调（把 7 降成 b7！）",
                    "把自然大调温顺的导音 `7` 降半音变成 **`b7`**（1-2-3-4-5-6-b7），大调明亮的三音依然在，但结尾少了学院派乖巧感，多了一股公路摇滚的野性洒脱（AC/DC、Beatles 经典走向 `A → G → D`，也是属七和弦 `X7` Solo 绝配）！",
                    9, "mixolydian", true, "E", false, HighlightChord: "A7",
                    KeyFormula: "Mixolydian = 自然大调 + 降 7 级（1-2-3-4-5-6-【b7】） · 完美契合属七和弦 X7 Solo",
                    PreferredLabelMode: FretboardLabelMode.Interval,
                    Overlay: new(
                        MinVisibleFret: 4,
                        MaxVisibleFret: 9,
                        PulseIntervals: [10],
                        HideOutOfFocusNotes: false,
                        BannerHint: "👀 金色脉冲标出 Mixolydian 特征音「b7」：大调里的洒脱摇滚味！")),

                new("③ Lydian（利底亚）：失重漂浮电影大调（把 4 升成 #4！）",
                    "把自然大调容易打架的 `4` 升高半音变成 **`#4`**（1-2-3-#4-5-6-7），不仅消除了半音冲突，还造出久石让与好莱坞科幻大片标志性的梦幻悬浮感（`Cmaj7 → D/C`）！点下方 4 颗胶囊对比，再在指板点出 Lydian 特征音 `#4`！",
                    0, "lydian", false, "", false, HighlightChord: "Cmaj7",
                    KeyFormula: "三大调式一句话：Dorian 小调亮 6 · Mixolydian 大调降 b7 · Lydian 大调升 #4",
                    PreferredLabelMode: FretboardLabelMode.Interval,
                    CompareItems:
                    [
                        new("A 自然小调 (含 b6=F)", "传统伤感叙事小调", TonicPitch: 9, ScaleId: "natural_minor"),
                        new("A Dorian (特征 6=F#)", "注意听 F# 带来的摩登灵动感！", TonicPitch: 9, ScaleId: "dorian"),
                        new("C Mixolydian (特征 b7=Bb)", "大调骨架配上摇滚 b7 洒脱尾韵", TonicPitch: 0, ScaleId: "mixolydian"),
                        new("C Lydian (特征 #4=F#)", "注意第 4 个音 F# 腾空而起的科幻仙气！", TonicPitch: 0, ScaleId: "lydian")
                    ],
                    Overlay: new(
                        PulseIntervals: [6],
                        HideOutOfFocusNotes: false,
                        BannerHint: "🎯 金色脉冲圈出 C Lydian 的梦幻特征音 #4（F#）：点击找出它！"),
                    Quiz: new("🎯 随堂闯关：当前上方是 C Lydian（1-2-3-#4-5-6-7），请在指板上点击找出它最具科幻感的特征音『#4（F#）』！",
                        TargetPitchClass: 6,
                        SuccessMessage: "耳朵和眼睛都太敏锐了！F# 正是 C Lydian 的 #4 特征音，垫在 Cmaj7 上仙气十足！"))
            ],
            Tier: TheoryLessonTier.Master,
            Glossary:
            [
                new("教会调式", "Church Modes", "把自然大调从不同音级出发或固定主音修改特征音得到的 7 种色彩音阶体系。"),
                new("平行对比法", "Parallel Mode Approach", "全部固定同一主音对比调式差异（如 C 大调 vs C Lydian），听辨色彩最快最稳。"),
                new("特征音", "Characteristic Note", "区别于普通自然大小调的那 1 颗核心色彩音（Dorian=6 · Mixolydian=b7 · Lydian=#4）。"),
                new("多利亚 / 混合利底亚 / 利底亚", "Dorian / Mixolydian / Lydian", "现代吉他实战最高频的三大调式，分别对应 Funk 酷小调、摇滚属七、科幻漂浮大调。")
            ]),

        new("u5_15_three_nps", "⚡ 高级 · 教会调式与 3NPS 速弹双核", "27",
            "3NPS（每弦三音）七把位斜向几何：速弹与模进高速公路",
            "开启每弦严格 3 个音的对称矩阵，让三连音、四音模进与击勾连奏快如闪电",
            [
                new("传统 CAGED 弹七声的痛点：每弦音数不对称",
                    "弹七声音阶时，传统纵向 CAGED 指型有的弦弹 3 个音、有的弦只弹 2 个音——一旦速度飙起来做三音模进或高速交替拨弦，右手换弦节奏就会一脚深一脚浅。为此，现代吉他手发明了 **`3NPS（3 Notes Per String 每弦三音）`** 系统！",
                    7, "major", false, "", false,
                    ShowThreeNps: true, ThreeNpsPos: 0,
                    KeyFormula: "3NPS 核心定义：6 根弦 × 每弦严格 3 个音 = 18 音（跨越两个多八度，拨弦规律 100% 对称！）",
                    PreferredLabelMode: FretboardLabelMode.ScaleDegree),

                new("七个斜向跑道把位：从 6 弦 1～7 级顺次出发",
                    "看上方自动点亮的 3NPS 彩色斜框！因为自然大调有 7 个音级，从 6 弦的第 1～7 级分别起步、每弦往上铺满 3 个音，自然向琴身倾斜延伸出 **`1把 ～ 7把`**（点指板顶部 `1把～7把` 徽章可逐把检视）！",
                    7, "major", false, "", false,
                    ShowThreeNps: true, ThreeNpsPos: 1,
                    KeyFormula: "3NPS 把位口诀：1把起于 1 级（Ionian） · 2把起于 2 级（Dorian） · 6把起于 6 级（关系小调第 1 把！）",
                    PreferredLabelMode: FretboardLabelMode.ScaleDegree),

                new("单弦左手只有 3 种指距模具：全全 · 半全 · 全半",
                    "别被斜框吓到！在任意一根弦上按 3 个自然音，左手间距永远逃不出 3 种模板：① **`全+全`**（如 3-5-7 品，微张手型）；② **`半+全`**（如 5-6-8 品，1-2-4 指）；③ **`全+半`**（如 5-7-8 品，1-3-4 指）！而且相邻两弦经常出现完全相同的手型复制！",
                    7, "major", false, "", false,
                    ShowThreeNps: true, ThreeNpsPos: 1,
                    KeyFormula: "单弦三音仅 3 种模板：『全全（隔1隔1）』、『半全（紧挨+隔1）』、『全半（隔1+紧挨）』",
                    PreferredLabelMode: FretboardLabelMode.NoteName,
                    Quiz: new("🎯 随堂闯关：当前聚焦在 G 大调 3NPS 第 1 把位（6弦从 3 品 G 出发：3-5-7品）。请点击 6 弦第 3 个音『7 品 B』感受张手跨度！",
                        TargetPitchClass: 11, RequiredStringIdx: 0, MinFret: 6, MaxFret: 8,
                        SuccessMessage: "手型到位！G 大调 6 弦 3-5-7 品与 5 弦 3-5-7 品连续两根弦都是『全+全』对称张手！"))
            ],
            PracticeDrillId: "u1_3nps_major",
            Tier: TheoryLessonTier.Master,
            Glossary:
            [
                new("每弦三音系统", "3NPS (3 Notes Per String)", "在每根琴弦上严格排列 3 个音阶音的斜向指型体系，是现代摇滚/金属速弹核心。"),
                new("交替拨弦", "Alternate Picking", "右手拨片严格「下-上-下-上」往复拨弦，配合 3NPS 极易建立稳定机械节奏。"),
                new("音阶模进", "Scale Sequence", "把 3 音或 4 音短小动机顺着音阶逐级重复推进（如 123-234-345）的经典乐句技法。"),
                new("连音击勾", "Legato", "左手靠连续击弦(H)与勾弦(P)发声、减少右手拨片颗粒感的丝滑连奏技巧。")
            ]),

        new("u5_16_hybrid_navigation", "⚡ 高级 · 教会调式与 3NPS 速弹双核", "28",
            "CAGED × 3NPS 双核融合与对角线滑音高速公路",
            "高手从不二选一！把纵向和弦锚点与斜向滑音高速路焊成一张完整指板网",
            [
                new("抒情歌唱、双音加花、推弦揉弦 → 选纵向 CAGED！",
                    "当你在民谣弹唱间奏加花、弹 R&B 双音（Double Stops），或者需要精准停在当前和弦内音上做深情推弦时，纵向紧凑的 **`CAGED`** 不用大劈叉，食指还能随时横按垫出和弦底色，稳如泰山。",
                    7, "major_pent", true, "G", true, HighlightChord: "G",
                    KeyFormula: "CAGED 主场：和弦旋律编配（Chord Melody） · 五声蓝调推弦 · 同把位靶向内音勾勒",
                    PreferredLabelMode: FretboardLabelMode.ScaleDegree),

                new("三连音/十六分模进、跨两八度冲刺 → 切斜向 3NPS！",
                    "当音乐推向高潮，需要从低音 6 弦一口气用三音/四音模进或高速连音冲上高音 1 弦时，立刻切到 **`3NPS`** 斜向跑道——每弦固定 3 音永不卡壳，还顺势把左手从低把位自然送入高把位甜点区！",
                    7, "major", false, "", false,
                    ShowThreeNps: true, ThreeNpsPos: 0,
                    KeyFormula: "3NPS 主场：三音/四音模进 · 高速交替拨弦与连音（Legato） · 跨两八度长线条冲刺",
                    PreferredLabelMode: FretboardLabelMode.ScaleDegree),

                new("终极换挡离合器：「对角线滑音高速公路」无缝穿梭",
                    "怎么把两套系统焊成一张网？用无名指或食指 **『顺弦滑音 2 品（Slide）』** 作为换挡离合器！看上方指板的发光对角线滑音箭轨（A 小调：`6弦3→5 · 4弦5→7 · 3弦7→9 · 1弦10→12`），轻轻一滑就从低音区直飞 12 品高音歌唱区！",
                    9, "minor_pent", true, "ALL", true,
                    KeyFormula: "小调五声黄金对角线（A小调）：6弦(3s5) → 5弦(5-7) → 4弦(5s7) → 3弦(5-7s9) → 2弦(8-10) → 1弦(8-10s12)",
                    PreferredLabelMode: FretboardLabelMode.NoteName,
                    Overlay: new(
                        Arrows:
                        [
                            new(0, 3, 0, 5, "Slide↗", "#EA580C", Curved: true),
                            new(2, 5, 2, 7, "Slide↗", "#EA580C", Curved: true),
                            new(3, 7, 3, 9, "Slide↗", "#EA580C", Curved: true),
                            new(5, 10, 5, 12, "Slide↗", "#EA580C", Curved: true)
                        ],
                        HideOutOfFocusNotes: false,
                        BannerHint: "👀 顺弦滑音 2 品箭轨：一条对角线从 3 品直冲 12 品高音区！"),
                    Quiz: new("🎯 全套毕业闯关：在 A 小调对角线滑音路线上，3 弦 7 品 D 往右滑 2 品到『3 弦 9 品』是什么音？请点击「3 弦 9 品」验证！",
                        TargetPitchClass: 4, RequiredStringIdx: 3, MinFret: 8, MaxFret: 10,
                        SuccessMessage: "恭喜通关全部四阶 28 节吉他实用乐理课！3 弦 9 品正是五音 E，这一滑直接把你送进了 8–10 品高音歌唱区！"))
            ],
            PracticeDrillId: "u1_slide_mpent",
            Tier: TheoryLessonTier.Master,
            Glossary:
            [
                new("双音和声", "Double Stops", "同时拨响两根琴弦构成的三度、六度或四度双音，是民谣、R&B 与摇滚加花核心。"),
                new("对角线五声音阶", "Diagonal Pentatonic", "通过顺弦滑音把 3 个相邻五声把位斜向串联成一条横跨 3–12 品的流畅通路。"),
                new("滑音换把", "Position Shift via Slide", "利用手指顺弦滑奏 2 品作为无缝换把桥梁，消除生硬跳把感。"),
                new("和弦旋律编配", "Chord Melody", "一把吉他同时弹奏和弦伴奏与主旋律线条的指弹/爵士高级表现手法。")
            ])
    ];
}
