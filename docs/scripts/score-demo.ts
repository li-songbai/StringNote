// Rebuild from the repo root with the frontend's esbuild:
// app/Xianpu.Tauri/node_modules/.bin/esbuild docs/scripts/score-demo.ts --bundle --minify --outfile=docs/score-demo.js
import { drawChordDiagram, type Voicing } from "../../app/Xianpu.Tauri/src/chord-diagram";
import { chordDegreeName, transposeChordName } from "../../app/Xianpu.Tauri/src/harmony";
import catalog from "../../crates/score/src/chord_catalog.json";
import sample from "../samples/morning-window.xianpu.json";

type Shape = { Id:string; Name:string; Frets:(number|null)[]; Fingers:number[] };
const shapes = new Map<string, Shape>();
for (const shape of catalog as Shape[]) if (!shapes.has(shape.Name)) shapes.set(shape.Name, shape);
function diagram(chord:string) {
  const shape=shapes.get(chord);
  if(!shape) return null;
  const canvas=document.createElement("canvas");
  canvas.width=136;canvas.height=112;
  canvas.setAttribute("aria-hidden","true");
  const ctx=canvas.getContext("2d");
  if(!ctx) return null;
  ctx.scale(2,2);
  const voicing:Voicing={id:shape.Id,frets:shape.Frets,fingers:shape.Fingers};
  drawChordDiagram(ctx,voicing,-1,4,7.5);
  return canvas;
}
for (const root of document.querySelectorAll<HTMLElement>("[data-score-demo]")) {
  const isSample=root.dataset.scoreDemo==="sample";
  const buttons=[...root.querySelectorAll<HTMLButtonElement>(".demo-tools button")];
  const bars=root.querySelector<HTMLDivElement>("#bars");
  const status=root.querySelector<HTMLSpanElement>("#demo-status");
  const keyLabel=root.querySelector<HTMLSpanElement>("#demo-key");
  const transpose=root.querySelector<HTMLButtonElement>("#transpose");
  if (!bars||!status||!keyLabel) continue;
  const panel=bars, note=status, tonic=keyLabel;
  // The homepage retains the previously approved chord-only excerpt. The
  // full four-mode demo uses the downloadable sample as its source of truth.
  const sequence=isSample?sample.Lines.flatMap(line=>line.Chords.map(chord=>chord.Name)):["E","C#m","A","B"];
  let original=false,mode="diagram";
  function render(){
    const key=isSample?sample.SelectedKey:original?"G":"E";
    panel.replaceChildren();panel.dataset.mode=mode;
    const seen=new Set<string>();
    const symbols=sequence.map(chord=>original?transposeChordName(chord,3):chord);
    symbols.forEach((chord,index)=>{
      const cell=document.createElement("div"),name=document.createElement("strong"),position=document.createElement("span");
      name.textContent=mode==="degree"?chordDegreeName(chord,key):chord;
      position.textContent=String(index+1).padStart(2,"0");position.className="chord-index";
      cell.append(name);
      if(mode==="diagram"||(mode==="first"&&!seen.has(chord))){
        const figure=diagram(chord);if(figure)cell.append(figure);
      }
      cell.append(position);seen.add(chord);panel.append(cell);
    });
    panel.setAttribute("aria-label",key+" 调的和弦进行："+symbols.join("、"));
    tonic.textContent=key+" 调";
    note.textContent=isSample?(mode==="first"?"第 4 小节的 C 已出现，只显示和弦名。":"四小节 · 72 BPM · 原创练习谱"):(original?"已回原调 G":"当前 E 调 · 原调 G");
    if(transpose){
      transpose.textContent=original?"切回 E 调":"回原调 G";
      transpose.setAttribute("aria-pressed",String(original));
    }
    buttons.forEach(btn=>btn.setAttribute("aria-pressed",String(btn.dataset.mode===mode)));
  }
  buttons.forEach(btn=>btn.addEventListener("click",()=>{mode=btn.dataset.mode||"diagram";render();}));
  transpose?.addEventListener("click",()=>{original=!original;render();});
  render();
}
