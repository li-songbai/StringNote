import { useId, useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";

export function AndroidDisclosure({ compact, label, hint, forceOpen = false, children }: {
  compact: boolean;
  label: string;
  hint?: string;
  forceOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const expanded = open || forceOpen;
  return <div className="android-disclosure" data-compact={compact || undefined}>
    {compact && <button type="button" className="android-disclosure-trigger" aria-expanded={expanded}
      aria-controls={id} onClick={() => setOpen(!open)}>
      <span>{label}</span>{hint && <small>{hint}</small>}<ChevronDown className="size-4" aria-hidden="true" />
    </button>}
    <div id={id} className="android-disclosure-body" hidden={compact && !expanded}>{children}</div>
  </div>;
}
