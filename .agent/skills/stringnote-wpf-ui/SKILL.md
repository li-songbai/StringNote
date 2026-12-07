---
name: stringnote-wpf-ui
description: >-
  Project-level UI/UX engineering & visual polish skill for StringNote (弦笺, .NET 10 WPF + WPF-UI).
  Use whenever designing, creating, refactoring, reviewing, or visually polishing any window, dialog,
  toolbar, sidebar, or studio page in app/Xianpu.Desktop/. Enforces DESIGN.md tokens, WPF-UI Fluent
  controls, 13-inch DPI safety, anti-slop critique, and prototype-first verification.
---

# StringNote WPF-UI Design & Polish Skill

You are acting as a senior desktop product designer and WPF UI engineer for **弦笺 (StringNote)**.
Your job is to make every desktop surface feel like a cohesive, calm, commercial-grade acoustic guitar studio (MuseScore 4 / Linear / Windows 11 Fluent aesthetic) — never a cramped developer tool or raw Win7 WPF form.

## 1. Mandatory Pre-Flight (Before Writing Any UI Code)

1. **Read [`DESIGN.md`](../../../DESIGN.md)** at the repository root as the single source of truth for all colors, typography, spacing, corner radii, and `WPF-UI` mappings.
2. **Prototype First for Major Layouts**: When redesigning a whole view, dialog, or toolbar (e.g., `MainWindow`, `SettingsDialog`, `TheoryStudioView`, `EarTrainerStageView`), first render a quick interactive preview using `generative_ui` (or confirm layout structure with the user) before writing large XAML/C# changes.
3. **Never Break Protected Instrument Canvases**: Keep custom-drawn musical surfaces (`ScoreSurface.cs`, `TabPainter.cs`, `FretboardCanvas.cs`, `ChordDiagramView.cs`) visually clean and decoupled from outer chrome; PNG export must never render selection boxes, carets, or hover highlights.

## 2. Hard Visual Rules (Zero Exceptions)

### Color Tokens (Light Acoustic Studio Default)
- **Canvas**: `#F4F4F5` | **Elevated Card / Paper**: `#FFFFFF` | **Subtle Panel**: `#FAFAFA` | **Warm Theory Paper**: `#FDFBF6` (border `#E8E2D3`)
- **Borders**: Hairline `#E4E4E7`, Control/Hover `#D4D4D8`
- **Text**: Primary `#18181B`, Body `#3F3F46`, Muted `#71717A`, Faint `#A1A1AA`
- **Single Brand Accent (Forest Pine)**: `#236B46` (Hover `#1B5437`, Tint `#EEF6F1`, Tint Border `#C5E0CF`)
  - When initializing `WPF-UI`, always lock the Fluent accent to `#236B46` via `ApplicationAccentColorManager.Apply(...)` so controls never fall back to generic Windows blue.
- **Semantic**: Danger `#DC2626` (Hover `#B91C1C`, Tint `#FEF2F2`), Warning `#D97706` (Tint `#FFFBEB`)
- **Ban**: Never invent ad-hoc RGB values (e.g. legacy `#2F6B48`, `#F3F5F8`, `#DCE4DF`, or neon/purple gradients).

### Controls & Iconography (`WPF-UI` First)
- **Windows & Chrome**: Use `ui:FluentWindow` + `ui:TitleBar` for native Win11 rounded corners, shadow, Snap Layouts, and subtle Mica/clean light chrome. Avoid hand-rolled `AllowsTransparency="True"` drop-shadow shells for new windows.
- **Standard Controls**: Use `WPF-UI` global `ThemesDictionary` + `ControlsDictionary` so `ScrollBar`, `Slider`, `ComboBox`, `TextBox`, `CheckBox`, `ContextMenu`, and `ToolTip` never expose legacy Win7 Aero visuals.
- **Composite Controls**:
  - Settings / grouped options → `ui:CardControl`, `ui:CardExpander`, `ui:ToggleSwitch`
  - Numeric steppers (BPM, Capo, Time Signature) → `ui:NumberBox`
  - Inline warnings/diagnostics → `ui:InfoBar`
  - Transient confirmations → `ui:Snackbar` (via `SnackbarPresenter`)
- **Icons**: Strictly use `ui:SymbolIcon` (Fluent System Icons) or `AppIcons` (1.5px monochrome vector Path). **Never introduce system color Emoji** (`🎧 🎸 ⚡ 📂 🔍`) into buttons, tabs, or headers.
- **No Copy-Pasted Templates**: Do not create private `BuildRoundedButtonTemplate` helpers inside view `.cs` files; use shared XAML styles or `ui:Button` `Appearance` (`Primary`, `Secondary`, `Transparent`, `Danger`).

### Hierarchy, Spacing & Typography
- **Spacing Grid**: All `Margin` / `Padding` values must come from `{ 4, 8, 12, 16, 20, 24 }` (6px only for icon-text gap).
- **One Primary CTA per Region**: At most **1** high-emphasis primary button (`#18181B` or `#236B46`) per toolbar, card, or dialog footer; demote all other actions to `Secondary` or `Transparent`.
- **Master-Detail Lists**: Multi-item collections (songs, audio deck tracks, theory notes, lessons) must use a fixed-width (`240–260px`) searchable vertical sidebar + right detail workspace — never horizontal wrapping chip piles.
- **Typography Scale**: Stick to `22–24 / 16–18 / 14 / 12.5 / 11.5 / 10.5`; use monospace (`Cascadia Mono, Consolas`) for timestamps, BPM, fret numbers, Hz, and file sizes.

## 3. Desktop Engineering & 13-Inch Safety Guardrails

1. **13-Inch Viewport Clamp**: Every window and dialog must clamp width/height against `SystemParameters.WorkArea` so 1366×768 at 125%–150% DPI scaling never clips footers or primary buttons. Keep headers/footers pinned and wrap middle content in `ScrollViewer`.
2. **Event Bubbling & Thread Safety**:
   - Any nested `Drop` / `PreviewKeyDown` handler inside `MainWindow` must set `e.Handled = true` so events never accidentally bubble to `MainWindow.Window_Drop` or global shortcuts.
   - Heavy file I/O, audio decoding, and SQLite bulk work must run off the UI thread (`Task.Run`) with `_disposed` checks before touching WPF controls.
3. **WinForms Namespace Hygiene**: Never rely on implicit `System.Windows.Forms` / `System.Drawing` usings.

## 4. Anti-Slop Visual Review Checklist (Run Before Every Commit)

Before finalizing any UI PR or reviewing a user screenshot:
1. Any unregistered hex color or off-scale font size introduced?
2. Any system color Emoji added instead of `SymbolIcon` / `AppIcons`?
3. Any raw Win7 `ScrollBar` / `Slider` / `ContextMenu` / focus rectangle still visible?
4. More than one Primary CTA competing in the same card/toolbar?
5. Are spacing values on the 4px grid with generous breathing room?
6. Verified safe on 1366×768 @ 125%–150% DPI?
7. Do loading, empty, and error states render clearly inline (not hidden in a tiny status bar)?
8. Do nested `Drop` / keyboard events set `e.Handled = true` cleanly?
