import {
  AlertTriangle,
  FilePlus2,
  Flame,
  FolderOpen,
  Guitar,
  Library,
  LoaderCircle,
  Play,
  RotateCcw,
  SearchX,
  Settings,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";

export interface StudioWelcomeProps {
  mode: "compose" | "practice";
  busy: boolean;
  libraryCount: number;
  filteredRowCount: number;
  hasFilters: boolean;
  sidebarOpen: boolean;
  catalogReady: boolean;
  restoring: boolean;
  catalogError: string | null;
  resumeSong?: { id: string; title: string } | null;
  onImportExample: (file: File) => void;
  onImportFile: () => void;
  onCreateBlank: () => void;
  onOpenLibrary: () => void;
  onResumeSong?: (id: string) => void;
  onClearFilters: () => void;
  onRetryCatalog: () => void;
  onOpenSettings: () => void;
  onSwitchToCompose: () => void;
  onOpenDrill: () => void;
  onOpenTheory: () => void;
}

export function StudioWelcome({
  mode,
  busy,
  libraryCount,
  filteredRowCount,
  hasFilters,
  sidebarOpen,
  catalogReady,
  restoring,
  catalogError,
  resumeSong,
  onImportExample,
  onImportFile,
  onCreateBlank,
  onOpenLibrary,
  onResumeSong,
  onClearFilters,
  onRetryCatalog,
  onOpenSettings,
  onSwitchToCompose,
  onOpenDrill,
  onOpenTheory,
}: StudioWelcomeProps) {
  const isPractice = mode === "practice";
  const isLoadingState = !catalogReady || restoring;
  const isErrorState = !isLoadingState && Boolean(catalogError) && libraryCount === 0;
  const isFilterEmptyState = !isLoadingState && !isErrorState && libraryCount > 0 && hasFilters && filteredRowCount === 0;
  const hasLibrarySongs = libraryCount > 0;
  const resumeTitle = resumeSong?.title.trim() || "最近曲谱";

  return (
    <Card className="studio-welcome" data-welcome-mode={mode}>
      <svg className="welcome-neck" viewBox="0 0 480 112" aria-hidden="true">
        {[36, 118, 195, 268, 337, 402, 464].map((x) => (
          <line key={x} x1={x} x2={x} y1="12" y2="100" stroke="currentColor" strokeWidth={x === 36 ? 5 : 1.5} />
        ))}
        {[16, 32, 48, 64, 80, 96].map((y, i) => (
          <line key={y} x2="480" y1={y} y2={y} stroke="currentColor" strokeWidth={1 + i * 0.24} />
        ))}
        {[[77, 32], [157, 64], [232, 80]].map(([x, y], i) => (
          <g key={x}>
            <circle cx={x} cy={y} r="12" fill="var(--brand)" />
            <text x={x} y={y + 4} textAnchor="middle" fill="var(--primary-fg)" fontSize="12" fontWeight="bold">{i + 1}</text>
          </g>
        ))}
      </svg>

      {isLoadingState ? (
        <div role="status" aria-live="polite" className="grid justify-items-center gap-2.5 px-5 py-2">
          <LoaderCircle className="size-6 animate-spin text-[var(--brand-ink)]" aria-hidden="true" />
          <h2 className="m-0 text-lg font-semibold text-foreground">正在恢复曲库与上次曲谱…</h2>
          <p className="m-0 max-w-sm text-xs leading-relaxed text-muted-foreground">
            请稍候，曲谱就绪后会自动打开，不会重复导入或重置草稿。
          </p>
        </div>
      ) : isErrorState ? (
        <>
          <div role="alert" className="grid justify-items-center gap-2 px-5">
            <AlertTriangle className="size-6 text-destructive" aria-hidden="true" />
            <h2 className="m-0 text-lg font-semibold text-foreground">曲库读取失败</h2>
            <p className="m-0 max-w-sm text-xs leading-relaxed text-muted-foreground">{catalogError}</p>
          </div>
          <div className="flex flex-wrap justify-center gap-2 px-4">
            <Button type="button" disabled={busy} onClick={onRetryCatalog}>
              <RotateCcw aria-hidden="true" />重试读取曲库
            </Button>
            <Button type="button" variant="outline" disabled={busy} onClick={onOpenSettings}>
              <Settings aria-hidden="true" />检查曲库路径
            </Button>
          </div>
        </>
      ) : isFilterEmptyState ? (
        <>
          <div className="grid justify-items-center gap-2 px-5">
            <SearchX className="size-6 text-muted-foreground" aria-hidden="true" />
            <h2 className="m-0 text-lg font-semibold text-foreground">当前筛选下没有匹配的曲谱</h2>
            <p className="m-0 max-w-sm text-xs leading-relaxed text-muted-foreground">
              本地曲库共有 {libraryCount} 首曲谱，清空筛选条件即可重新查看全部曲目。
            </p>
          </div>
          <div className="flex flex-wrap justify-center gap-2 px-4">
            <Button type="button" disabled={busy} onClick={onClearFilters}>
              <RotateCcw aria-hidden="true" />清除筛选条件
            </Button>
            {!sidebarOpen && (
              <Button type="button" variant="outline" disabled={busy} onClick={onOpenLibrary}>
                <Library aria-hidden="true" />展开曲库
              </Button>
            )}
          </div>
        </>
      ) : isPractice ? (
        <>
          <div className="grid justify-items-center gap-2 px-5">
            <h2 className="m-0 text-xl font-semibold text-foreground">
              {hasLibrarySongs ? "先选一首曲谱，开始上琴练曲" : "还没有可练习的曲谱"}
            </h2>
            <p className="m-0 max-w-md text-xs leading-relaxed text-muted-foreground">
              {hasLibrarySongs
                ? `曲库共有 ${libraryCount} 首曲谱，选中后可启用自动滚屏、六线谱试听与伴奏循环；下方独立节拍器与调音器现在就能使用。`
                : "导入一份曲谱或先去写谱新建曲目后即可上琴练曲；下方独立节拍器与调音器现在就能直接使用。"}
            </p>
          </div>
          <div className="flex flex-wrap justify-center gap-2 px-4">
            {hasLibrarySongs && resumeSong && onResumeSong ? (
              <>
                <Button type="button" disabled={busy} onClick={() => onResumeSong(resumeSong.id)}>
                  <Play aria-hidden="true" />继续练《{resumeTitle}》
                </Button>
                <Button type="button" variant="outline" disabled={busy} onClick={onOpenLibrary}>
                  <Library aria-hidden="true" />{sidebarOpen ? "定位曲库选曲" : "打开曲库选曲"}
                </Button>
              </>
            ) : hasLibrarySongs ? (
              <>
                <Button type="button" disabled={busy} onClick={onOpenLibrary}>
                  <Library aria-hidden="true" />{sidebarOpen ? "定位曲库选曲" : "打开曲库选曲"}
                </Button>
                <Button type="button" variant="outline" disabled={busy} onClick={onImportFile}>
                  <FolderOpen aria-hidden="true" />导入曲谱
                </Button>
              </>
            ) : (
              <>
                <Button type="button" disabled={busy} onClick={onImportFile}>
                  <FolderOpen aria-hidden="true" />导入曲谱
                </Button>
                <Button type="button" variant="outline" disabled={busy} onClick={onSwitchToCompose}>
                  <FilePlus2 aria-hidden="true" />前往写谱新建
                </Button>
              </>
            )}
          </div>
          <Button type="button" size="sm" variant="ghost" className="text-muted-foreground" onClick={onOpenDrill}>
            <Flame aria-hidden="true" />去每日练功热身
          </Button>
        </>
      ) : hasLibrarySongs ? (
        <>
          <div className="grid justify-items-center gap-2 px-5">
            <h2 className="m-0 text-xl font-semibold text-foreground">选择曲谱继续写谱</h2>
            <p className="m-0 max-w-md text-xs leading-relaxed text-muted-foreground">
              本地曲库共有 {libraryCount} 首曲谱。可继续上次编辑，或在曲库中挑选一首打开。
            </p>
          </div>
          <div className="flex flex-wrap justify-center gap-2 px-4">
            {resumeSong && onResumeSong ? (
              <>
                <Button type="button" disabled={busy} onClick={() => onResumeSong(resumeSong.id)}>
                  <Play aria-hidden="true" />继续《{resumeTitle}》
                </Button>
                {!sidebarOpen ? (
                  <Button type="button" variant="outline" disabled={busy} onClick={onOpenLibrary}>
                    <Library aria-hidden="true" />打开曲库选曲
                  </Button>
                ) : (
                  <Button type="button" variant="outline" disabled={busy} onClick={onCreateBlank}>
                    <FilePlus2 aria-hidden="true" />新建曲谱
                  </Button>
                )}
              </>
            ) : (
              <>
                <Button type="button" disabled={busy} onClick={onOpenLibrary}>
                  <Library aria-hidden="true" />{sidebarOpen ? "定位曲库选曲" : "打开曲库选曲"}
                </Button>
                <Button type="button" variant="outline" disabled={busy} onClick={onCreateBlank}>
                  <FilePlus2 aria-hidden="true" />新建曲谱
                </Button>
              </>
            )}
          </div>
          <Button type="button" size="sm" variant="ghost" className="text-muted-foreground" onClick={onOpenTheory}>
            <Guitar aria-hidden="true" />打开乐理指板
          </Button>
        </>
      ) : (
        <>
          <div className="grid justify-items-center gap-2 px-5">
            <h2 className="m-0 text-xl font-semibold text-foreground">弦笺 · StringNote</h2>
            <p className="m-0 max-w-md text-xs leading-relaxed text-muted-foreground">
              已有谱可直接导入。打开示例会在本地曲库新建一份可编辑的歌词谱。按 ? 可查看首谱步骤。
            </p>
          </div>
          <div className="flex flex-wrap justify-center gap-2 px-4">
            <Button type="button" disabled={busy} onClick={onCreateBlank}>
              <FilePlus2 aria-hidden="true" />新建空白曲谱
            </Button>
            <Button type="button" variant="outline" disabled={busy} onClick={onImportFile}>
              <FolderOpen aria-hidden="true" />导入曲谱
            </Button>
            <Button type="button" variant="outline" disabled={busy} onClick={() => onImportExample(new File(
              ["把第一句写在这里\n点一个字试着加和弦\n再写一句自己的歌词"],
              "我的第一首谱.txt", { type: "text/plain" },
            ))}>
              <Guitar aria-hidden="true" />打开示例
            </Button>
          </div>
          <Button type="button" size="sm" variant="ghost" className="text-muted-foreground" onClick={onOpenTheory}>
            <Guitar aria-hidden="true" />打开乐理指板
          </Button>
        </>
      )}
    </Card>
  );
}
