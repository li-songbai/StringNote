import { useCallback, useEffect, useRef, useState } from "react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";

const EMPTY_VALUE = "__studio_select_empty__";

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
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const bindTrigger = useCallback((node: HTMLButtonElement | null) => {
    trigger.current = node;
    setDialog(node?.closest("dialog") ?? null);
  }, []);
  const focusTrigger = () => {
    if (dialog?.open && trigger.current?.isConnected) {
      trigger.current.focus({ preventScroll: true });
    }
    window.setTimeout(() => {
      if (dialog?.open && trigger.current?.isConnected) trigger.current.focus({ preventScroll: true });
    }, 0);
  };
  useEffect(() => {
    if (!open || !dialog) return;
    // Native dialogs can also receive a close request without a keydown (e.g. platform Back).
    const cancel = (event: Event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      setOpen(false);
      if (dialog.open) trigger.current?.focus({ preventScroll: true });
      window.setTimeout(() => {
        if (dialog.open) trigger.current?.focus({ preventScroll: true });
      }, 0);
    };
    const keydown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || !(event.target instanceof Node)
        || !dialog.contains(event.target)) return;
      cancel(event);
    };
    dialog.addEventListener("cancel", cancel, true);
    dialog.ownerDocument.addEventListener("keydown", keydown, true);
    return () => {
      dialog.removeEventListener("cancel", cancel, true);
      dialog.ownerDocument.removeEventListener("keydown", keydown, true);
    };
  }, [dialog, open]);
  const encodedValue = String(value) === "" ? EMPTY_VALUE : String(value);
  return <Select
    value={encodedValue}
    onValueChange={(next) => onChange(next === EMPTY_VALUE ? "" : next)}
    disabled={disabled}
    open={open}
    onOpenChange={setOpen}
  >
    <SelectTrigger ref={bindTrigger}
      id={id} size="sm" aria-label={label} className={cn("studio-select-control", className)}><SelectValue placeholder="请选择" /></SelectTrigger>
    <SelectContent portalContainer={portalContainer ?? dialog} position="popper" sideOffset={5} collisionPadding={10} className="studio-control-menu max-h-72"
      onCloseAutoFocus={(event) => {
        if (!dialog?.open) return;
        event.preventDefault();
        focusTrigger();
      }}>
      {options.map(([key, text]) => {
        const encoded = String(key) === "" ? EMPTY_VALUE : String(key);
        return <SelectItem value={encoded} key={encoded}>{text}</SelectItem>;
      })}
    </SelectContent>
  </Select>;
}
