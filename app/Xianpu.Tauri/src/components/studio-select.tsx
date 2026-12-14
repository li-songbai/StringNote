import { useState } from "react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";

export function StudioSelect({ id, label, value, options, disabled, className, onChange, portalContainer }: {
  id?: string;
  label: string;
  value: string | number;
  options: readonly (readonly [string | number, string])[];
  disabled?: boolean;
  className?: string;
  portalContainer?: HTMLElement | null;
  onChange: (value: string) => void;
}) {
  const [dialog, setDialog] = useState<HTMLDialogElement | null>(null);
  return <Select value={String(value)} onValueChange={onChange} disabled={disabled}>
    <SelectTrigger ref={(node) => { if (node) setDialog(node.closest("dialog")); }}
      id={id} size="sm" aria-label={label} className={cn("studio-select-control", className)}><SelectValue placeholder="请选择" /></SelectTrigger>
    <SelectContent portalContainer={portalContainer ?? dialog} position="popper" sideOffset={6} collisionPadding={10} className="studio-control-menu">
      {options.map(([key, text]) => <SelectItem value={String(key)} key={key}>{text}</SelectItem>)}
    </SelectContent>
  </Select>;
}
