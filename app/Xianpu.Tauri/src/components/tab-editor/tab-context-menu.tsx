import { ContextMenu } from "radix-ui";
import type { TabEdit } from "@/session";
import { tabColumnExpression, tabDuration, tabLinkOptions, tabStrumOptions, tabTechniques, type TabBar, type TabNote } from "@/tab";

export function TabContextMenuContent({
  androidPractice,
  note,
  rhythm,
  currentArticulation,
  pitchedNote,
  savedGraceFret,
  selectedSection,
  selectedBar,
  selectedColumn,
  copiedBar,
  barCount,
  focusTabField,
  setCellArticulation,
  setCellRhythm,
  queueGridEdit,
  setNote,
  shiftSlot,
  copyBar,
  pasteBar,
  duplicateBar,
  insertBar,
  removeBar,
}: {
  androidPractice: boolean;
  note?: TabNote;
  rhythm?: TabBar["ColumnMetas"][number];
  currentArticulation: { technique: number; link: number; graceLink: number };
  pitchedNote: boolean;
  savedGraceFret: string;
  selectedSection: number;
  selectedBar: number;
  selectedColumn: number;
  copiedBar: boolean;
  barCount: number;
  focusTabField: (id: string) => void;
  setCellArticulation: (change: { technique: number } | { link: number }) => void;
  setCellRhythm: (change: { duration: number } | { strum: number } | { tuplet: number }) => void;
  queueGridEdit: (edit: TabEdit) => void;
  setNote: (value: string) => void;
  shiftSlot: (insert: boolean) => void;
  copyBar: () => void;
  pasteBar: () => void;
  duplicateBar: () => void;
  insertBar: () => void;
  removeBar: () => void;
}) {
  return (
    <ContextMenu.Content className="library-menu" collisionPadding={8}>
      <ContextMenu.Item className="library-menu-item" onSelect={() => focusTabField("tab-fret")}>编辑品位…</ContextMenu.Item>
      {androidPractice ? <>
        <ContextMenu.Item className="library-menu-item" disabled={!note} onSelect={() => focusTabField("tab-technique")}>演奏技巧…</ContextMenu.Item>
        <ContextMenu.Item className="library-menu-item" disabled={!note} onSelect={() => focusTabField("tab-link")}>连接下一音…</ContextMenu.Item>
        <ContextMenu.Item className="library-menu-item" onSelect={() => focusTabField("tab-duration")}>完整节奏设置…</ContextMenu.Item>
      </> : <>
      <ContextMenu.Sub>
        <ContextMenu.SubTrigger className="library-menu-item" disabled={!note}>演奏技巧 ›</ContextMenu.SubTrigger>
        <ContextMenu.SubContent className="library-menu max-h-[60vh] overflow-auto" sideOffset={4}>
          {tabTechniques.map((label, value) => <ContextMenu.CheckboxItem key={value} className="library-menu-item"
            checked={currentArticulation.technique === value} onSelect={() => setCellArticulation({ technique: value })}>
            {label || "无技巧"}<ContextMenu.ItemIndicator className="ml-auto">✓</ContextMenu.ItemIndicator>
          </ContextMenu.CheckboxItem>)}
          <ContextMenu.Separator className="library-menu-separator" />
          <ContextMenu.Item className="library-menu-item" onSelect={() => focusTabField("tab-grace-fret")}
            disabled={!pitchedNote && !savedGraceFret}>设置装饰音…</ContextMenu.Item>
        </ContextMenu.SubContent>
      </ContextMenu.Sub>
      <ContextMenu.Sub>
        <ContextMenu.SubTrigger className="library-menu-item" disabled={!note}>连接下一音 ›</ContextMenu.SubTrigger>
        <ContextMenu.SubContent className="library-menu" sideOffset={4}>
          {tabLinkOptions.map((label, value) => <ContextMenu.CheckboxItem key={value} className="library-menu-item"
            checked={currentArticulation.link === value} onSelect={() => setCellArticulation({ link: value })}>
            {label || "无连接"}<ContextMenu.ItemIndicator className="ml-auto">✓</ContextMenu.ItemIndicator>
          </ContextMenu.CheckboxItem>)}
        </ContextMenu.SubContent>
      </ContextMenu.Sub>
      <ContextMenu.Sub>
        <ContextMenu.SubTrigger className="library-menu-item">拍位节奏 ›</ContextMenu.SubTrigger>
        <ContextMenu.SubContent className="library-menu" sideOffset={4}>
          {[0, 1, 2, 4, 8, 16, 32, 64].map((value) => <ContextMenu.CheckboxItem key={value} className="library-menu-item"
            checked={tabDuration(rhythm) === value} onSelect={() => setCellRhythm({ duration: value })}>
            {value === 0 ? "自动时值" : value === 1 ? "全音符" : `${value} 分音符`}
            <ContextMenu.ItemIndicator className="ml-auto">✓</ContextMenu.ItemIndicator>
          </ContextMenu.CheckboxItem>)}
          <ContextMenu.Separator className="library-menu-separator" />
          <ContextMenu.CheckboxItem className="library-menu-item" checked={!!rhythm?.Dotted}
            onSelect={() => queueGridEdit({ kind: "toggleColumnMark", section: selectedSection, bar: selectedBar,
              column: selectedColumn, mark: "dotted" })}>
            附点<ContextMenu.ItemIndicator className="ml-auto">✓</ContextMenu.ItemIndicator>
          </ContextMenu.CheckboxItem>
          {([
            ["accent", "重音"], ["palmMute", "掌根闷音 P.M."], ["letRing", "延响 let ring"],
          ] as const).map(([mark, label]) => <ContextMenu.CheckboxItem key={mark} className="library-menu-item"
            disabled={!!rhythm?.IsRest} checked={tabColumnExpression(rhythm)[mark]}
            onSelect={() => queueGridEdit({ kind: "toggleColumnMark", section: selectedSection, bar: selectedBar,
              column: selectedColumn, mark })}>
            {label}<ContextMenu.ItemIndicator className="ml-auto">✓</ContextMenu.ItemIndicator>
          </ContextMenu.CheckboxItem>)}
          <ContextMenu.Sub>
            <ContextMenu.SubTrigger className="library-menu-item">扫弦与琶音 ›</ContextMenu.SubTrigger>
            <ContextMenu.SubContent className="library-menu" sideOffset={4}>
              {tabStrumOptions.map((label, value) => <ContextMenu.CheckboxItem key={value} className="library-menu-item"
                disabled={!!rhythm?.IsRest} checked={tabColumnExpression(rhythm).strum === value}
                onSelect={() => setCellRhythm({ strum: value })}>
                {label}<ContextMenu.ItemIndicator className="ml-auto">✓</ContextMenu.ItemIndicator>
              </ContextMenu.CheckboxItem>)}
            </ContextMenu.SubContent>
          </ContextMenu.Sub>
          <ContextMenu.Sub>
            <ContextMenu.SubTrigger className="library-menu-item">连音组 ›</ContextMenu.SubTrigger>
            <ContextMenu.SubContent className="library-menu" sideOffset={4}>
              {[0, 2, 3, 4, 5, 6, 7].map((value) => <ContextMenu.CheckboxItem key={value} className="library-menu-item"
                checked={tabColumnExpression(rhythm).tuplet === value} onSelect={() => setCellRhythm({ tuplet: value })}>
                {value ? `${value} 连音` : "无连音组"}<ContextMenu.ItemIndicator className="ml-auto">✓</ContextMenu.ItemIndicator>
              </ContextMenu.CheckboxItem>)}
            </ContextMenu.SubContent>
          </ContextMenu.Sub>
          <ContextMenu.Item className="library-menu-item" onSelect={() => focusTabField("tab-duration")}>完整节奏设置…</ContextMenu.Item>
        </ContextMenu.SubContent>
      </ContextMenu.Sub>
      </>}
      <ContextMenu.Item className="library-menu-item" onSelect={() => focusTabField("tab-chord-mark")}>和弦标记…</ContextMenu.Item>
      <ContextMenu.Item className="library-menu-item" disabled={!note} onSelect={() => setNote("")}>删除音符</ContextMenu.Item>
      <ContextMenu.Separator className="library-menu-separator" />
      <ContextMenu.Item className="library-menu-item" onSelect={() => shiftSlot(true)}>插入拍位，后续右移</ContextMenu.Item>
      <ContextMenu.Item className="library-menu-item" onSelect={() => shiftSlot(false)}>删除拍位，后续左移</ContextMenu.Item>
      <ContextMenu.Separator className="library-menu-separator" />
      <ContextMenu.Item className="library-menu-item" onSelect={copyBar}>复制小节</ContextMenu.Item>
      <ContextMenu.Item className="library-menu-item" disabled={!copiedBar} onSelect={pasteBar}>粘贴小节</ContextMenu.Item>
      <ContextMenu.Item className="library-menu-item" onSelect={duplicateBar}>复制并追加小节</ContextMenu.Item>
      <ContextMenu.Item className="library-menu-item" onSelect={insertBar}>后插空白小节</ContextMenu.Item>
      <ContextMenu.Item className="library-menu-item" disabled={barCount <= 1} onSelect={removeBar}>删除本小节</ContextMenu.Item>
    </ContextMenu.Content>
  );
}
