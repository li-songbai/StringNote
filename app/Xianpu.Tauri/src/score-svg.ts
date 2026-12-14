import { a4Height, paintScore, scorePaperWidth, type ScoreLayout } from "./score";
import type { ScorePaint } from "./score-paint";

const svgNamespace = "http://www.w3.org/2000/svg";
const xmlNamespace = "http://www.w3.org/XML/1998/namespace";

function svgElement<K extends keyof SVGElementTagNameMap>(tag: K, attributes: Record<string, string | number>) {
  const element = document.createElementNS(svgNamespace, tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, String(value));
  return element;
}

type Brush = ScorePaint["fillStyle"];
function solidColor(brush: Brush) {
  if (typeof brush !== "string") throw new Error("谱面打印仅支持纯色绘制。");
  return brush;
}

type Graphics = {
  parent: SVGElement;
  x: number;
  y: number;
  fillStyle: Brush;
  strokeStyle: Brush;
  lineWidth: number;
  font: string;
  textAlign: CanvasTextAlign;
};

class SvgScorePaint implements ScorePaint {
  private graphics: Graphics;
  private readonly stack: Graphics[] = [];
  private readonly defs = svgElement("defs", {});
  private path: string[] = [];
  private clipCount = 0;

  constructor(svg: SVGSVGElement, private readonly measure: CanvasRenderingContext2D, private readonly page: number) {
    this.graphics = { parent: svg, x: 0, y: 0, fillStyle: "#000", strokeStyle: "#000",
      lineWidth: 1, font: "10px sans-serif", textAlign: "start" };
    svg.append(this.defs);
  }

  get fillStyle() { return this.graphics.fillStyle; }
  set fillStyle(value: Brush) { this.graphics.fillStyle = value; }
  get strokeStyle() { return this.graphics.strokeStyle; }
  set strokeStyle(value: Brush) { this.graphics.strokeStyle = value; }
  get lineWidth() { return this.graphics.lineWidth; }
  set lineWidth(value: number) { this.graphics.lineWidth = value; }
  get font() { return this.graphics.font; }
  set font(value: string) { this.graphics.font = value; }
  get textAlign() { return this.graphics.textAlign; }
  set textAlign(value: CanvasTextAlign) { this.graphics.textAlign = value; }

  save() { this.stack.push({ ...this.graphics }); }
  restore() { this.graphics = this.stack.pop() ?? this.graphics; }
  translate(x: number, y: number) { this.graphics.x += x; this.graphics.y += y; }
  beginPath() { this.path = []; }

  private point(x: number, y: number) {
    return `${this.graphics.x + x} ${this.graphics.y + y}`;
  }
  moveTo(x: number, y: number) { this.path.push(`M ${this.point(x, y)}`); }
  lineTo(x: number, y: number) { this.path.push(`L ${this.point(x, y)}`); }
  quadraticCurveTo(cx: number, cy: number, x: number, y: number) {
    this.path.push(`Q ${this.point(cx, cy)} ${this.point(x, y)}`);
  }
  rect(x: number, y: number, width: number, height: number) {
    this.moveTo(x, y);
    this.lineTo(x + width, y);
    this.lineTo(x + width, y + height);
    this.lineTo(x, y + height);
    this.path.push("Z");
  }
  arc(x: number, y: number, radius: number, start: number, end: number) {
    if (start !== 0 || end !== Math.PI * 2) throw new Error("谱面包含尚未支持的圆弧。");
    this.moveTo(x + radius, y);
    this.path.push(`A ${radius} ${radius} 0 0 1 ${this.point(x - radius, y)}`,
      `A ${radius} ${radius} 0 0 1 ${this.point(x + radius, y)} Z`);
  }
  fill() {
    this.graphics.parent.append(svgElement("path", { d: this.path.join(" "), fill: solidColor(this.fillStyle) }));
  }
  stroke() {
    this.graphics.parent.append(svgElement("path", { d: this.path.join(" "), fill: "none",
      stroke: solidColor(this.strokeStyle), "stroke-width": this.lineWidth }));
  }
  clip() {
    const id = `score-print-${this.page}-clip-${++this.clipCount}`;
    const clip = svgElement("clipPath", { id });
    clip.append(svgElement("path", { d: this.path.join(" ") }));
    this.defs.append(clip);
    const group = svgElement("g", { "clip-path": `url(#${id})` });
    this.graphics.parent.append(group);
    this.graphics.parent = group;
  }
  fillRect(x: number, y: number, width: number, height: number) {
    this.graphics.parent.append(svgElement("rect", { x: this.graphics.x + Math.min(x, x + width),
      y: this.graphics.y + Math.min(y, y + height), width: Math.abs(width), height: Math.abs(height),
      fill: solidColor(this.fillStyle) }));
  }
  measureText(text: string) {
    this.measure.font = this.font;
    return this.measure.measureText(text);
  }
  fillText(text: string, x: number, y: number) {
    const anchor = this.textAlign === "center" ? "middle" : this.textAlign === "right" || this.textAlign === "end" ? "end" : "start";
    const node = svgElement("text", { x: this.graphics.x + x, y: this.graphics.y + y,
      fill: solidColor(this.fillStyle), "text-anchor": anchor });
    node.style.font = this.font;
    node.setAttributeNS(xmlNamespace, "xml:space", "preserve");
    node.textContent = text;
    this.graphics.parent.append(node);
  }
}

export function vectorScorePage(layout: ScoreLayout, page: number, measure: CanvasRenderingContext2D) {
  const svg = svgElement("svg", {
    viewBox: `0 0 ${scorePaperWidth} ${a4Height}`,
    width: "210mm",
    height: "297mm",
    role: "img",
    "aria-label": `乐谱第 ${page + 1} 页`,
  });
  paintScore(new SvgScorePaint(svg, measure, page), layout, page);
  return svg;
}
