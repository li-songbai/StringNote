import { ChevronDown, SlidersHorizontal } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import type { TabBarSettings, TabEdit } from "@/session";
import type { TabBar, TabSection } from "@/tab";
import { barPatterns, barSettings, options, timeSignatures, type BarPattern } from "./tab-editor-utils";

export function TabBarControls({
  track,
  measure,
  selectedSection,
  selectedBar,
  busy,
  fragmentBusy,
  canPreview,
  narrowInspectorOpen,
  setNarrowInspectorOpen,
  onSelectBar,
  onUpdateBarRepeat,
  onEditTab,
  onSelectPattern,
  onFocusTabField,
  onExportFragment,
}: {
  track: TabSection;
  measure: TabBar;
  selectedSection: number;
  selectedBar: number;
  busy: boolean;
  fragmentBusy: boolean;
  canPreview: boolean;
  narrowInspectorOpen: boolean;
  setNarrowInspectorOpen: (updater: (open: boolean) => boolean) => void;
  onSelectBar: (bar: number) => void;
  onUpdateBarRepeat: (change: Partial<Pick<TabBarSettings, "repeatStart" | "repeatEnd" | "repeatCount" | "alternateEnding" | "preserveImportedEnding">>) => void;
  onEditTab: (edit: TabEdit) => void;
  onSelectPattern: (id: BarPattern) => void;
  onFocusTabField: (id: string) => void;
  onExportFragment: (midi?: boolean) => void;
}) {
  const settings = barSettings(measure);
  return (
    <div className="tab-inline-bar flex flex-wrap items-center gap-1.5">
      <label htmlFor="tab-bar" className="text-xs font-medium text-muted-foreground">小节</label>
      <NativeSelect id="tab-bar" size="sm" value={selectedBar} disabled={busy}
        onChange={(event) => onSelectBar(Number(event.target.value))}>
        {options(track.Bars.length)}
      </NativeSelect>
      <Button type="button" size="xs" variant={measure.RepeatStart ? "secondary" : "outline"} aria-pressed={!!measure.RepeatStart} disabled={busy}
        onClick={() => onUpdateBarRepeat({ repeatStart: !measure.RepeatStart })}>||: 起点</Button>
      <Button type="button" size="xs" variant={measure.RepeatEnd ? "secondary" : "outline"} aria-pressed={!!measure.RepeatEnd} disabled={busy}
        onClick={() => onUpdateBarRepeat({ repeatEnd: !measure.RepeatEnd })}>:|| 终点</Button>
      {measure.RepeatEnd && (
        <NativeSelect size="xs" aria-label="当前小节反复次数" value={settings.repeatCount} disabled={busy}
          onChange={(event) => onUpdateBarRepeat({ repeatCount: Number(event.target.value) })}>
          {Array.from({ length: 15 }, (_, index) => index + 2).map((count) => <option key={count} value={count}>×{count}</option>)}
        </NativeSelect>
      )}
      <NativeSelect size="xs" aria-label="当前小节反复房号"
        value={settings.preserveImportedEnding ? "imported" : settings.alternateEnding} disabled={busy}
        onChange={(event) => onUpdateBarRepeat({ alternateEnding: Number(event.target.value), preserveImportedEnding: false })}>
        {settings.preserveImportedEnding && (
          <option value="imported" disabled>
            原谱多房号（{Array.from({ length: 8 }, (_, i) => i + 1)
              .filter((pass) => ((measure.AlternateEndingMask ?? 0) & (1 << (pass - 1))) !== 0).join("、")}）
          </option>
        )}
        <option value={0}>无跳房</option><option value={1}>一房</option><option value={2}>二房</option>
      </NativeSelect>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <Button type="button" size="xs" variant="outline" disabled={busy}>拍号<ChevronDown className="size-3 opacity-70" aria-hidden="true" /></Button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Content className="library-menu" align="start">
          {Array.from(new Set(["", ...timeSignatures, measure.TimeSignature ?? ""])).map((signature) => (
            <DropdownMenu.CheckboxItem key={signature} className="library-menu-item"
              checked={(measure.TimeSignature ?? "") === signature} onSelect={() => {
                if ((measure.TimeSignature ?? "") !== signature) onEditTab({
                  kind: "configureBar", section: selectedSection, bar: selectedBar, settings: { ...settings, timeSignature: signature },
                });
              }}>
              {signature || "沿用段落拍号"}
              <DropdownMenu.ItemIndicator className="ml-auto">✓</DropdownMenu.ItemIndicator>
            </DropdownMenu.CheckboxItem>
          ))}
          <DropdownMenu.Separator className="library-menu-separator" />
          <DropdownMenu.Item className="library-menu-item" onSelect={() => onFocusTabField("tab-meter")}>打开小节属性…</DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Root>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <Button type="button" size="xs" variant="outline" disabled={busy}>模板<ChevronDown className="size-3 opacity-70" aria-hidden="true" /></Button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Content className="library-menu" align="start">
          {barPatterns.map(({ id, label }) => (
            <DropdownMenu.Item key={id} className="library-menu-item" onSelect={() => onSelectPattern(id)}>{label}</DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Root>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <Button type="button" size="xs" variant="outline" disabled={busy || fragmentBusy}>导入/导出<ChevronDown className="size-3 opacity-70" aria-hidden="true" /></Button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Content className="library-menu" align="start">
          <DropdownMenu.Item className="library-menu-item" onSelect={() => onFocusTabField("tab-ascii")}>导入 ASCII 文本谱…</DropdownMenu.Item>
          <DropdownMenu.Item className="library-menu-item" onSelect={() => onFocusTabField("tab-fragment-file")}>导入六线谱片段…</DropdownMenu.Item>
          <DropdownMenu.Separator className="library-menu-separator" />
          <DropdownMenu.Item className="library-menu-item" onSelect={() => onExportFragment()}>导出六线谱片段…</DropdownMenu.Item>
          <DropdownMenu.Item className="library-menu-item" disabled={!canPreview} onSelect={() => onExportFragment(true)}>导出标准 MIDI…</DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Root>
      <Button type="button" size="xs" variant="outline"
        disabled={busy || (!measure.Notes.length && !measure.ColumnMetas.length && !(measure.ChordMarks?.length))}
        title="清空当前小节的所有品位、时值与和弦标记（可撤销）"
        onClick={() => onEditTab({ kind: "clearBar", section: selectedSection, bar: selectedBar })}>清空小节</Button>
      <Button type="button" size="xs" variant={narrowInspectorOpen ? "secondary" : "outline"}
        className="ml-auto lg:hidden" aria-expanded={narrowInspectorOpen}
        onClick={() => setNarrowInspectorOpen((v) => !v)}>
        <SlidersHorizontal className="size-3.5" aria-hidden="true" />
        {narrowInspectorOpen ? "收起检查器" : "当前格检查器"}
      </Button>
    </div>
  );
}
