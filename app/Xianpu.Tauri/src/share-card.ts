import QRCode from "qrcode";
import jsQR from "jsqr";
import { extractScoreChords } from "./harmony";
import { canvasPng } from "./print";
import { decodeShareInput, embedScoreInPng, encodeShareToken, extractScoreFromPng } from "./share-code";
import type { Score } from "./score";

const CARD_W = 1080;
const CARD_H = 540;
const FONT = '"Microsoft YaHei UI", "PingFang SC", "Segoe UI", sans-serif';

export async function decodeQrFromRgba(
  data: Uint8ClampedArray,
  width: number,
  height: number,
): Promise<Score | null> {
  const hit = jsQR(data, width, height, { inversionAttempts: "dontInvert" });
  if (!hit?.data) return null;
  return decodeShareInput(hit.data);
}

export async function renderShareCardPng(score: Score): Promise<Uint8Array> {
  const token = await encodeShareToken(score);
  if (token.length > 2900) {
    throw new Error("曲谱数据超过二维码容量上限，请改用「导出 PNG」或「复制 2 行隐形口令」。");
  }

  const canvas = document.createElement("canvas");
  canvas.width = CARD_W;
  canvas.height = CARD_H;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("无法初始化名片画布。");

  // Outer studio background & ticket body
  ctx.fillStyle = "#F4F4F5";
  ctx.fillRect(0, 0, CARD_W, CARD_H);

  ctx.fillStyle = "#FFFFFF";
  ctx.strokeStyle = "#E4E4E7";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.roundRect(24, 24, CARD_W - 48, CARD_H - 48, 20);
  ctx.fill();
  ctx.stroke();

  // Pine green left ribbon
  ctx.fillStyle = "#236B46";
  ctx.beginPath();
  ctx.roundRect(24, 24, 14, CARD_H - 48, [20, 0, 0, 20]);
  ctx.fill();

  // Ticket stub dashed divider
  const stubX = 680;
  ctx.save();
  ctx.setLineDash([8, 8]);
  ctx.strokeStyle = "#D4D4D8";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(stubX, 46);
  ctx.lineTo(stubX, CARD_H - 46);
  ctx.stroke();
  ctx.restore();

  // Ticket notches
  ctx.fillStyle = "#F4F4F5";
  ctx.beginPath();
  ctx.arc(stubX, 24, 14, 0, Math.PI * 2);
  ctx.arc(stubX, CARD_H - 24, 14, 0, Math.PI * 2);
  ctx.fill();

  // Brand tag
  ctx.fillStyle = "#EEF6F1";
  ctx.beginPath();
  ctx.roundRect(64, 58, 168, 32, 16);
  ctx.fill();
  ctx.fillStyle = "#236B46";
  ctx.font = `600 15px ${FONT}`;
  ctx.fillText("弦笺 · StringNote", 82, 79);

  // Title & artist
  const title = score.Title?.trim() || "未命名曲谱";
  ctx.fillStyle = "#18181B";
  ctx.font = `700 38px ${FONT}`;
  ctx.fillText(title.length > 16 ? `${title.slice(0, 15)}…` : title, 64, 150);

  const artist = score.Artist?.trim() || "吉他弹唱 / 指弹曲谱";
  ctx.fillStyle = "#71717A";
  ctx.font = `400 20px ${FONT}`;
  ctx.fillText(artist.length > 28 ? `${artist.slice(0, 27)}…` : artist, 64, 190);

  // Metadata badges (Key / Capo / BPM / TAB count)
  const key = score.SelectedKey?.trim() || score.OriginalKey?.trim() || "C";
  const metaPills = [
    `1 = ${key}`,
    score.Capo ? `变调夹 ${score.Capo}` : "不夹变调夹",
    score.Bpm ? `${score.Bpm} BPM` : "",
    score.TabSections?.length ? `${score.TabSections.length} 段六线谱` : "",
  ].filter(Boolean);

  let pillX = 64;
  ctx.font = `600 15px ${FONT}`;
  for (const label of metaPills) {
    const w = ctx.measureText(label).width + 24;
    ctx.fillStyle = "#FAFAFA";
    ctx.strokeStyle = "#E4E4E7";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(pillX, 224, w, 34, 8);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = "#3F3F46";
    ctx.fillText(label, pillX + 12, 246);
    pillX += w + 10;
  }

  // Unique chords preview
  const chords = [...extractScoreChords(score).keys()].slice(0, 8);
  ctx.fillStyle = "#71717A";
  ctx.font = `500 14px ${FONT}`;
  ctx.fillText(chords.length ? "主要和弦" : "纯六线谱 / 歌词谱", 64, 302);

  if (chords.length) {
    let cx = 64;
    let cy = 320;
    ctx.font = `700 16px ${FONT}`;
    for (const chord of chords) {
      const w = Math.max(54, ctx.measureText(chord).width + 22);
      if (cx + w > stubX - 36) {
        cx = 64;
        cy += 42;
      }
      ctx.fillStyle = "#EEF6F1";
      ctx.beginPath();
      ctx.roundRect(cx, cy, w, 32, 8);
      ctx.fill();
      ctx.fillStyle = "#236B46";
      ctx.fillText(chord, cx + 11, cy + 21);
      cx += w + 10;
    }
  }

  // Footer hint
  ctx.fillStyle = "#71717A";
  ctx.font = `400 14px ${FONT}`;
  ctx.fillText("打开弦笺 → 口令分享 → Ctrl+V 贴图或选图，即可无损还原可编辑曲谱", 64, CARD_H - 58);

  // QR Code on right stub
  const qrSize = 316;
  const qrCanvas = document.createElement("canvas");
  await QRCode.toCanvas(qrCanvas, token, {
    width: qrSize,
    margin: 2,
    errorCorrectionLevel: "L",
    color: { dark: "#18181B", light: "#FFFFFF" },
  });
  const qrX = stubX + Math.round((CARD_W - 24 - stubX - qrSize) / 2);
  const qrY = 82;
  ctx.drawImage(qrCanvas, qrX, qrY, qrSize, qrSize);

  ctx.fillStyle = "#3F3F46";
  ctx.font = `600 15px ${FONT}`;
  ctx.textAlign = "center";
  ctx.fillText("微信免原图 · 扫码 / 贴图直导", stubX + (CARD_W - 24 - stubX) / 2, qrY + qrSize + 36);

  const rawPng = new Uint8Array(await (await canvasPng(canvas)).arrayBuffer());
  return embedScoreInPng(rawPng, score);
}

export async function decodeScoreFromImageBytes(bytes: Uint8Array, mime = "image/png"): Promise<Score> {
  let metadataError: unknown;
  try {
    const fromChunk = await extractScoreFromPng(bytes);
    if (fromChunk) return fromChunk;
  } catch (error) {
    metadataError = error;
  }

  // Fallback path: scan QR code via jsQR (survives WeChat / QQ image compression)
  const blob = new Blob([new Uint8Array(bytes)], { type: mime });
  const bitmap = await createImageBitmap(blob).catch((error: unknown) => { throw metadataError ?? error; });
  try {
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("无法解码图片像素。");
    ctx.drawImage(bitmap, 0, 0);

    // 1) Full image scan
    const full = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
    const hitFull = await decodeQrFromRgba(full.data, full.width, full.height);
    if (hitFull) return hitFull;

    // 2) Right-half crop scan (for 1080x540 ticket share cards)
    const cropX = Math.floor(bitmap.width * 0.5);
    const cropW = bitmap.width - cropX;
    if (cropW > 64) {
      const right = ctx.getImageData(cropX, 0, cropW, bitmap.height);
      const hitRight = await decodeQrFromRgba(right.data, right.width, right.height);
      if (hitRight) return hitRight;
    }
  } finally {
    bitmap.close();
  }

  throw metadataError ?? new Error("未能从图片中识别到弦笺隐形曲谱或有效二维码。");
}
