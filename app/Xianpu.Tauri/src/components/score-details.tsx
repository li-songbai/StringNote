import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useStudioDialogDismiss } from "@/components/studio-dialog";
import type { Score } from "@/score";

export type Details = { title: string; artist: string; category: string };

export function ScoreDetails({ score, busy, categories, close, onDirtyChange, saveDetails }: {
  score: Score;
  busy: boolean;
  categories?: string[];
  close?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  saveDetails: (details: Details) => Promise<unknown> | void;
}) {
  const Title = score.Title ?? "";
  const Artist = score.Artist ?? "";
  const Category = score.Category ?? "";
  const [title, setTitle] = useState(Title);
  const [artist, setArtist] = useState(Artist);
  const [category, setCategory] = useState(Category);
  useEffect(() => { setTitle(Title); setArtist(Artist); setCategory(Category); }, [Title, Artist, Category]);
  const changed = title.trim() !== Title || artist.trim() !== Artist || category.trim() !== Category;
  useEffect(() => {
    onDirtyChange?.(changed);
    return () => onDirtyChange?.(false);
  }, [changed, onDirtyChange]);
  const categoryOptions = categories?.filter((item) => item && item !== "未分类") ?? [];
  const dismiss = useStudioDialogDismiss(() => close?.());

  return (
    <form
      className="flex min-h-0 flex-auto flex-col overflow-hidden"
      onSubmit={async (event) => {
        event.preventDefault();
        if (!changed || !title.trim() || busy) return;
        const result = await saveDetails({ title: title.trim(), artist: artist.trim(), category: category.trim() });
        if (result !== false && result !== undefined) close?.();
      }}
    >
      <div className="studio-dialog-body grid gap-4 p-5">
        <label className="grid gap-1.5 text-xs font-medium text-foreground" htmlFor="score-title">
          <span>歌名</span>
          <Input id="score-title" autoFocus value={title} onChange={(event) => setTitle(event.target.value)} required disabled={busy} />
        </label>
        <label className="grid gap-1.5 text-xs font-medium text-foreground" htmlFor="score-artist">
          <span>原唱 / 歌手</span>
          <Input id="score-artist" placeholder="选填，例如：陶喆" value={artist} onChange={(event) => setArtist(event.target.value)} disabled={busy} />
        </label>
        <div className="grid gap-2">
          <label className="grid gap-1.5 text-xs font-medium text-foreground" htmlFor="score-category">
            <span>所属分类</span>
            <Input
              id="score-category"
              placeholder="留空为未分类，或点选下方已有分类"
              list={categoryOptions.length ? "score-details-categories" : undefined}
              value={category}
              onChange={(event) => setCategory(event.target.value)}
              disabled={busy}
            />
          </label>
          {categoryOptions.length > 0 && (
            <>
              <datalist id="score-details-categories">
                {categoryOptions.map((item) => <option key={item} value={item} />)}
              </datalist>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="快速选择分类">
                {["未分类", ...categoryOptions].map((item) => {
                  const value = item === "未分类" ? "" : item;
                  const active = category.trim() === value;
                  return (
                    <Button
                      key={item}
                      type="button"
                      size="xs"
                      variant={active ? "default" : "outline"}
                      aria-pressed={active}
                      disabled={busy}
                      onClick={() => setCategory(value)}
                    >
                      {item}
                    </Button>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </div>
      <div className="studio-dialog-footer">
        {close && <Button type="button" variant="outline" disabled={busy} onClick={dismiss}>取消</Button>}
        <Button type="submit" disabled={busy || !changed || !title.trim()}>保存曲谱信息</Button>
      </div>
    </form>
  );
}
