import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { buildToneSelectGroups, resolveActiveToneKey } from "@/services/tone-service";
import type { GuitarTone } from "@/session";
import { useToneCatalog } from "@/tone-catalog";

export interface ToneSelectProps {
  id?: string;
  label: string;
  value: GuitarTone;
  disabled?: boolean;
  className?: string;
  portalContainer?: HTMLElement | null;
  triggerIcon?: ReactNode;
  onChange: (tone: GuitarTone) => void;
}

export function ToneSelect({
  id,
  label,
  value,
  disabled,
  className,
  portalContainer,
  triggerIcon,
  onChange,
}: ToneSelectProps) {
  const catalog = useToneCatalog();
  const [dialog, setDialog] = useState<HTMLDialogElement | null>(null);
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement | null>(null);

  const bindTrigger = useCallback((node: HTMLButtonElement | null) => {
    trigger.current = node;
    setDialog(node?.closest("dialog") ?? null);
  }, []);

  const focusTrigger = () => {
    if (dialog?.open && trigger.current?.isConnected) trigger.current.focus({ preventScroll: true });
    window.setTimeout(() => {
      if (dialog?.open && trigger.current?.isConnected) trigger.current.focus({ preventScroll: true });
    }, 0);
  };

  useEffect(() => {
    if (!open || !dialog) return;
    const cancel = (event: Event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      setOpen(false);
      if (dialog.open && trigger.current?.isConnected) trigger.current.focus({ preventScroll: true });
      window.setTimeout(() => {
        if (dialog.open && trigger.current?.isConnected) trigger.current.focus({ preventScroll: true });
      }, 0);
    };
    const keydown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || !(event.target instanceof Node) || !dialog.contains(event.target)) {
        return;
      }
      cancel(event);
    };
    dialog.addEventListener("cancel", cancel, true);
    dialog.ownerDocument.addEventListener("keydown", keydown, true);
    return () => {
      dialog.removeEventListener("cancel", cancel, true);
      dialog.ownerDocument.removeEventListener("keydown", keydown, true);
    };
  }, [dialog, open]);

  const groups = useMemo(() => buildToneSelectGroups(catalog), [catalog]);
  const resolvedValue = useMemo(() => resolveActiveToneKey(value, catalog), [value, catalog]);

  return (
    <Select
      value={resolvedValue}
      onValueChange={(next) => onChange(next as GuitarTone)}
      disabled={disabled}
      open={open}
      onOpenChange={setOpen}
    >
      <SelectTrigger
        ref={bindTrigger}
        id={id}
        size="sm"
        aria-label={label}
        className={cn("studio-select-control max-w-[190px]", className)}
      >
        {triggerIcon}
        <SelectValue placeholder="选择音色" />
      </SelectTrigger>
      <SelectContent
        portalContainer={portalContainer ?? dialog}
        position="popper"
        sideOffset={5}
        collisionPadding={10}
        className="studio-control-menu max-h-80"
        onCloseAutoFocus={(event) => {
          if (!dialog?.open) return;
          event.preventDefault();
          focusTrigger();
        }}
      >
        {groups.map((group, index) => (
          <Fragment key={group.category}>
            {index > 0 && <SelectSeparator />}
            <SelectGroup>
              <SelectLabel className="py-1 text-[11px] font-semibold text-muted-foreground">
                {group.label}
              </SelectLabel>
              {group.items.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectGroup>
          </Fragment>
        ))}
      </SelectContent>
    </Select>
  );
}
