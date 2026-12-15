// Rebuild from the repository root:
// app/Xianpu.Tauri/node_modules/.bin/esbuild docs/scripts/score-demo.ts --bundle --minify --outfile=docs/score-demo.js
import { drawChordDiagram, type Voicing } from "../../app/Xianpu.Tauri/src/chord-diagram";
import { chordDegreeName, transposeChordName } from "../../app/Xianpu.Tauri/src/harmony";
import catalog from "../../crates/score/src/chord_catalog.json";

// A short chord-only excerpt. No lyrics, melody, library ID, audio or full score.
const excerpt = { title: "温柔", artist: "五月天", key: "E", original: "G", semitones: 3,
  chords: ["E","C#m","A","B"] } as const;
type Shape = { Id:string; Name:string; Frets:(number|null)[]; Fingers:number[]; Label:string };
const choices = (name:string) => (catalog as Shape[]).filter(shape => shape.Name === name);
const buttons = [...document.querySelectorAll<HTMLButtonElement>(".demo-tools button")];
const bars=document.querySelector<HTMLDivElement>("#bars");
const status=document.querySelector<HTMLSpanElement>("#demo-status");
const keyLabel=document.querySelector<HTMLSpanElement>("#demo-key");
const transpose=document.querySelector<HTMLButtonElement>("#transpose");
let original=false, mode="diagram";
function diagram(chord:string) {
  const shape = choices(chord)[0];
  if(!shape) return null;
  const canvas=document.createElement("canvas");
  canvas.width=136;canvas.height=112;
  canvas.setAttribute("aria-hidden","true");
  const ctx=canvas.getContext("2d");
  if(!ctx) return null;
  ctx.scale(2,2);
  const voicing: Voicing={id:shape.Id,frets:shape.Frets,fingers:shape.Fingers};
  drawChordDiagram(ctx,voicing,-1,4,7.5);
  return canvas;
}
function render(){
  if(!bars||!status||!keyLabel||!transpose) return;
  const key=original?excerpt.original:excerpt.key;
  bars.replaceChildren();bars.dataset.mode=mode;
  const seen=new Set<string>();
  const symbols=excerpt.chords.map(chord=>original?transposeChordName(chord,excerpt.semitones):chord);
  symbols.forEach((chord, index)=>{
    const cell=document.createElement("div"),name=document.createElement("strong"),position=document.createElement("span");
    name.textContent=mode==="degree"?chordDegreeName(chord,key):chord;
    position.textContent="0"+(index+1);position.className="chord-index";
    cell.append(name);
    if(mode==="diagram"||(mode==="first"&&!seen.has(chord))){
      const figure=diagram(chord);
      if(figure) cell.append(figure);
    }
    cell.append(position);seen.add(chord);bars.append(cell);
  });
  bars.setAttribute("aria-label",key+" 调的和弦进行："+symbols.join("、"));
  keyLabel.textContent=key+" 调";
  status.textContent=original?"已回原调 G":"当前 E 调 · 原调 G";
  transpose.textContent=original?"切回 E 调":"回原调 G";
  transpose.setAttribute("aria-pressed",String(original));
  buttons.forEach(btn=>btn.setAttribute("aria-pressed",String(btn.dataset.mode===mode)));
}
buttons.forEach(btn=>btn.addEventListener("click",()=>{mode=btn.dataset.mode||"diagram";render();}));
transpose?.addEventListener("click",()=>{original=!original;render();});
render();