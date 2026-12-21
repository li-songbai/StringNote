import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import type { Score } from "@/score";

export type Details = { title: string; artist: string; category: string };

export function ScoreDetails({ score, busy, categories, close, saveDetails }: {
  score: Score;
  busy: boolean;
  categories?: string[];
  close?: () => void;
  saveDetails: (details: Details) => void;
}) {
  const Title = score.Title ?? "";
  const Artist = score.Artist ?? "";
  const Category = score.Category ?? "";
  const [title, setTitle] = useState(Title);
  const [artist, setArtist] = useState(Artist);
  const [category, setCategory] = useState(Category);
  useEffect(() => { setTitle(Title); setArtist(Artist); setCategory(Category); }, [Title, Artist, Category]);
  const changed = title.trim() !== Title || artist.trim() !== Artist || category.trim() !== Category;

  return <Card className="panel score-details-panel">
    <form onSubmit={(event) => {
      event.preventDefault();
      if (changed && title.trim()) saveDetails({ title, artist, category });
    }}>
      <label htmlFor="score-title">歌名</label>
      <Input id="score-title" value={title} onChange={(event) => setTitle(event.target.value)} required disabled={busy} />
      <label htmlFor="score-artist">歌手</label>
      <Input id="score-artist" value={artist} onChange={(event) => setArtist(event.target.value)} disabled={busy} />
      <label htmlFor="score-category">分类</label>
      <Input id="score-category" list={categories?.length ? "score-details-categories" : undefined} value={category} onChange={(event) => setCategory(event.target.value)} disabled={busy} />
      {!!categories?.length && (
        <datalist id="score-details-categories">
          {categories.filter((item) => item !== "未分类").map((item) => <option key={item} value={item} />)}
        </datalist>
      )}
      <div className="studio-dialog-actions">
        {close && <Button type="button" variant="outline" disabled={busy} onClick={close}>取消</Button>}
        <Button type="submit" disabled={busy || !changed || !title.trim()}>保存曲谱信息</Button>
      </div>
    </form>
  </Card>;
}
