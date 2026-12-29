import { drawScore, drawScoreIncremental, editableScoreLayout, layoutScore, type Score } from "../src/score";
import { renderPdf, renderScorePng } from "../src/print";
import { extractScoreFromPng } from "../src/share-code";

// Exercise real browser canvas encoding. Capture the binary request at the native boundary.
export async function verifyStaticExport() {
  const score: Score = {
    Title: "合成排版回归", SelectedKey: "G", TabSections: [],
    Lines: Array.from({ length: 16 }, (_, i) => ({
      Text: i === 1 ? "" : "合成测试行 " + i, AltLyrics: ["第二段"],
      Chords: [{ Position: 0, Name: "G", BeforeChar: true }],
    })),
  };
  const canvas = () => document.createElement("canvas");
  const layout = layoutScore(canvas(), score, { mode: "name", voicings: {}, columnMode: 1, overview: true });
  const reference = canvas();
  drawScore(reference, layout);
  const editor = canvas();
  drawScore(editor, editableScoreLayout(layout));
  if (editor.height === reference.height) throw Error("Editor fixture missing header difference");

  // A conspicuous selection/caret on the live editor must not appear in any exported page.
  const ctx = editor.getContext("2d")!;
  ctx.fillStyle = "#ff00ff";
  ctx.fillRect(0, 0, 160, 48);
  ctx.fillRect(180, 0, 3, 120);
  document.body.append(editor);
  async function compare(bytes: Uint8Array, expected: HTMLCanvasElement) {
    const bitmap = await createImageBitmap(new Blob([bytes.slice()], { type: "image/png" }));
    const { width, height } = expected;
    if (bitmap.width !== width || bitmap.height !== height) throw Error("Static dimensions changed");
    const decoded = canvas();
    decoded.width = width;
    decoded.height = height;
    const output = decoded.getContext("2d")!;
    output.drawImage(bitmap, 0, 0);
    bitmap.close();
    const actual = output.getImageData(0, 0, width, height).data;
    const wanted = expected.getContext("2d")!.getImageData(0, 0, width, height).data;
    let ink = 0;
    for (let i = 0; i < actual.length; i++) {
      if (actual[i] !== wanted[i]) throw Error("Unexpected export pixel at channel " + i);
      if (actual[i] < 100) ink++;
    }
    if (ink < 100) throw Error("Blank page");
  }
  const png = await renderScorePng(layout, score);
  await compare(png, reference);
  if ((await extractScoreFromPng(png))?.Title !== score.Title) throw Error("PNG score payload missing");

  // B2 incremental dirty-band canvas repaint must be pixel-identical to full drawScore.
  const incCanvas = canvas();
  drawScore(incCanvas, layout);
  const editedScore: Score = {
    ...score,
    Lines: score.Lines.map((line, i) => i === 4 ? { ...line, Text: "局部重绘验证行 4", Chords: [{ Position: 2, Name: "Em", BeforeChar: false }] } : line),
  };
  const editedLayout = layoutScore(canvas(), editedScore, { mode: "name", voicings: {}, columnMode: 1, overview: true }, layout);
  const paintKind = drawScoreIncremental(incCanvas, editedLayout, { layout, page: undefined, isDark: false });
  if (paintKind !== "band") throw Error("Expected incremental dirty-band repaint, got " + paintKind);
  const fullEdited = canvas();
  drawScore(fullEdited, editedLayout);
  const incPixels = incCanvas.getContext("2d")!.getImageData(0, 0, fullEdited.width, fullEdited.height).data;
  const fullPixels = fullEdited.getContext("2d")!.getImageData(0, 0, fullEdited.width, fullEdited.height).data;
  for (let i = 0; i < incPixels.length; i++) {
    if (incPixels[i] !== fullPixels[i]) throw Error("Incremental canvas pixel mismatch at channel " + i);
  }

  function verifyTransition(before: typeof layout, after: typeof layout, page?: number) {
    const actual = canvas();
    const expected = canvas();
    drawScore(actual, before, page);
    drawScore(expected, after, page);
    const kind = drawScoreIncremental(actual, after, { layout: before, page, isDark: false }, page);
    if (kind === "none" || actual.toDataURL() !== expected.toDataURL()) {
      throw Error("Stale chord labels or pagination after incremental paint");
    }
  }
  const options = { mode: "name" as const, voicings: {}, columnMode: 1, overview: false };
  const named = layoutScore(canvas(), score, options);
  const degree = layoutScore(canvas(), score, { ...options, mode: "degree" });
  verifyTransition(editableScoreLayout(named), editableScoreLayout(degree));
  const extended = layoutScore(canvas(), { ...score, Lines: [...score.Lines, ...score.Lines] }, options);
  if (named.pages.length === extended.pages.length) throw Error("Page count fixture unchanged");
  verifyTransition(named, extended, 0);

  let packet: ArrayBuffer | undefined;
  Object.assign(window, { __TAURI_INTERNALS__: {
    invoke: async (cmd: string, data: ArrayBuffer) => {
      if (cmd !== "render_pdf") throw Error(cmd);
      packet = data;
      return new ArrayBuffer(0);
    },
  } });
  await renderPdf(layout, () => {});
  if (!packet) throw Error("Missing PDF request");
  const view = new DataView(packet);
  let offset = 0;
  for (let i = 0; i < layout.pages.length; i++) {
    const size = view.getUint32(offset, true);
    offset += 4;
    drawScore(reference, layout, i, 3);
    await compare(new Uint8Array(packet, offset, size), reference);
    offset += size;
  }
  if (offset !== packet.byteLength) throw Error("Unexpected trailing page");
  const reader = new FileReader();
  const encoded = new Promise<string>((resolve, reject) => {
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onerror = () => reject(reader.error);
  });
  reader.readAsDataURL(new Blob([packet]));
  return { pages: layout.pages.length, packet: await encoded };
}
