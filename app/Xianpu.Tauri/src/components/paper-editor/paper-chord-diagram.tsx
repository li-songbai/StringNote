import type { ReactNode } from "react";
import { detectBarres, type Voicing } from "@/chord-diagram";
import { StudioDialog } from "@/components/studio-dialog";

export function ChordDiagram({ name, shape }: { name: string; shape: Voicing }) {
  const { frets, fingers } = shape;
  const base = Math.max(1, Math.min(...frets.filter((fret): fret is number => fret !== null && fret > 0)));
  const first = Math.max(...frets.map((fret) => fret ?? 0)) <= 4 ? 1 : base;
  const rows = Math.max(4, Math.max(...frets.map((fret) => fret ?? 0)) - first + 1);
  const barres = detectBarres(shape);
  return (
    <svg role="img" aria-label={`${name} 左手指法，从六弦到一弦`} width="124" height={32 + rows * 16}
      viewBox={`0 0 124 ${32 + rows * 16}`}>
      {first > 1 && <text fill="var(--muted)" x="22" y="34" textAnchor="end" fontSize="10" fontWeight="600">{first}品</text>}
      {Array.from({ length: rows + 1 }, (_, row) => (
        <line key={row} x1="30" x2="105" y1={22 + row * 16} y2={22 + row * 16}
          stroke="currentColor" strokeWidth={row === 0 && first === 1 ? 3 : 1} />
      ))}
      {frets.map((fret, index) => {
        const x = 30 + index * 15;
        return (
          <g key={`str-${index}`}>
            <line x1={x} x2={x} y1="22" y2={22 + rows * 16} stroke="currentColor" />
            {(fret === null || fret === 0) && (
              <text fill={fret === 0 ? "var(--brand-ink)" : "var(--muted)"} x={x} y="13" textAnchor="middle" fontSize="11.5">
                {fret === null ? "×" : "○"}
              </text>
            )}
          </g>
        );
      })}
      {barres.map((barre) => {
        const x1 = 30 + barre.from * 15;
        const x2 = 30 + barre.to * 15;
        const cy = 30 + (barre.fret - first) * 16;
        return (
          <g key={`barre-${barre.fret}-${barre.from}`}>
            <rect x={x1 - 4.4} y={cy - 4.4} width={x2 - x1 + 8.8} height="8.8" rx="4.4" fill="var(--brand)" />
            {barre.finger > 0 && (
              <text x={(x1 + x2) / 2} y={cy + 2.8} textAnchor="middle" fill="var(--primary-fg)" fontSize="8" fontWeight="600">
                {barre.finger}
              </text>
            )}
          </g>
        );
      })}
      {frets.map((fret, index) => {
        if (!fret || barres.some((barre) => barre.fret === fret && index >= barre.from && index <= barre.to)) return null;
        const x = 30 + index * 15;
        const cy = 30 + (fret - first) * 16;
        return (
          <g key={`dot-${index}`}>
            <circle cx={x} cy={cy} r="5" fill="var(--brand)" />
            {!!fingers[index] && (
              <text x={x} y={cy + 3} textAnchor="middle" fill="var(--primary-fg)" fontSize="8" fontWeight="600">
                {fingers[index]}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}

export function PaperPickerSurface({ modal, android, label, busy, close, children }: {
  modal: boolean;
  android: boolean;
  label: string;
  busy: boolean;
  close: () => void;
  children: ReactNode;
}) {
  return modal ? (
    <StudioDialog label={label} size="editor" layout="fixed" editor={{ busy }}
      className={android ? "android-paper-chord-dialog" : undefined} close={close}>
      {children}
    </StudioDialog>
  ) : <>{children}</>;
}
