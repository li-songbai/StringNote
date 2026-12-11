import { invoke } from "@tauri-apps/api/core";
import { drawScore, type ScoreLayout } from "./score";

export function canvasPng(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("无法生成谱面图像。"));
    }, "image/png");
  });
}

export async function renderPdf(layout: ScoreLayout, onProgress: (page: number) => void): Promise<Uint8Array> {
  const maxPages = 256;
  const maxBytes = 64 * 1024 * 1024;
  if (layout.pages.length > maxPages) throw new Error("PDF 超过 256 页。");
  const canvas = document.createElement("canvas");
  const parts: BlobPart[] = [];
  let total = 0;
  try {
    for (let page = 0; page < layout.pages.length; page++) {
      onProgress(page + 1);
      drawScore(canvas, layout, page, 3);
      const image = await canvasPng(canvas);
      total += 4 + image.size;
      if (total > maxBytes) throw new Error("A4 页面数据超过 64 MiB。");
      const header = new ArrayBuffer(4);
      new DataView(header).setUint32(0, image.size, true);
      parts.push(header, image);
    }
    const bytes = await new Blob(parts).arrayBuffer();
    const pdf = await invoke<ArrayBuffer>("render_pdf", bytes);
    return new Uint8Array(pdf);
  } finally {
    canvas.width = canvas.height = 1;
  }
}
