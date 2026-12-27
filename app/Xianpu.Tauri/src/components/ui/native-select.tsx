import * as React from "react";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";

const EMPTY_VALUE = "__native_select_empty__";

type ParsedOption = {
  kind: "option";
  value: string;
  label: React.ReactNode;
  disabled?: boolean;
  key: string;
};

type ParsedGroup = {
  kind: "group";
  label: string;
  options: ParsedOption[];
  key: string;
};

type ParsedEntry = ParsedOption | ParsedGroup;

function textFromNode(node: React.ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textFromNode).join("");
  if (React.isValidElement<{ children?: React.ReactNode }>(node)) return textFromNode(node.props.children);
  return "";
}

function encodeValue(val: string | number | readonly string[] | undefined): string {
  const s = val === undefined || val === null ? "" : String(val);
  return s === "" ? EMPTY_VALUE : s;
}

function decodeValue(val: string): string {
  return val === EMPTY_VALUE ? "" : val;
}

function extractEntries(children: React.ReactNode, prefix = ""): ParsedEntry[] {
  const entries: ParsedEntry[] = [];
  let idx = 0;
  React.Children.forEach(children, (child) => {
    if (!React.isValidElement<Record<string, unknown>>(child)) return;
    if (child.type === React.Fragment) {
      entries.push(...extractEntries(child.props.children as React.ReactNode, `${prefix}f${idx++}-`));
      return;
    }
    const isOptGroup = child.type === "optgroup" || child.type === NativeSelectOptGroup;
    const isOption = child.type === "option" || child.type === NativeSelectOption;
    if (isOptGroup) {
      const label = String(child.props.label ?? "");
      const groupOptions = extractEntries(child.props.children as React.ReactNode, `${prefix}g${idx}-`)
        .filter((e): e is ParsedOption => e.kind === "option");
      entries.push({ kind: "group", label, options: groupOptions, key: `${prefix}g${idx++}` });
    } else if (isOption) {
      const rawVal = child.props.value !== undefined ? String(child.props.value) : textFromNode(child.props.children as React.ReactNode);
      entries.push({
        kind: "option",
        value: encodeValue(rawVal),
        label: child.props.children as React.ReactNode,
        disabled: Boolean(child.props.disabled),
        key: `${prefix}o${idx++}-${rawVal}`,
      });
    }
  });
  return entries;
}

function NativeSelect({
  className,
  size = "default",
  value,
  defaultValue,
  onChange,
  disabled,
  name,
  required,
  id,
  children,
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
  "aria-invalid": ariaInvalid,
  title,
}: Omit<React.ComponentProps<"select">, "size"> & { size?: "xs" | "sm" | "default" }) {
  const [dialog, setDialog] = React.useState<HTMLDialogElement | null>(null);
  const [open, setOpen] = React.useState(false);
  const triggerRef = React.useRef<HTMLButtonElement | null>(null);
  const bindTrigger = React.useCallback((node: HTMLButtonElement | null) => {
    triggerRef.current = node;
    setDialog(node?.closest("dialog") ?? null);
  }, []);

  const entries = React.useMemo(() => extractEntries(children), [children]);
  const flatOptions = React.useMemo(
    () => entries.flatMap((entry) => (entry.kind === "group" ? entry.options : [entry])),
    [entries],
  );
  const isControlled = value !== undefined;
  const fallbackValue = defaultValue !== undefined ? encodeValue(defaultValue) : flatOptions[0]?.value;
  const currentEncoded = isControlled ? encodeValue(value) : undefined;

  React.useEffect(() => {
    if (!open || !dialog) return;
    const cancel = (event: Event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      setOpen(false);
      window.setTimeout(() => {
        if (dialog.open) triggerRef.current?.focus({ preventScroll: true });
      }, 30);
    };
    const keydown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || !(event.target instanceof Node) || !dialog.contains(event.target)) return;
      cancel(event);
    };
    dialog.addEventListener("cancel", cancel, true);
    dialog.ownerDocument.addEventListener("keydown", keydown, true);
    return () => {
      dialog.removeEventListener("cancel", cancel, true);
      dialog.ownerDocument.removeEventListener("keydown", keydown, true);
    };
  }, [dialog, open]);

  const sizeClasses = size === "xs"
    ? "h-7 px-2 text-xs gap-1.5"
    : size === "sm"
      ? "h-8 px-2.5 text-[12.5px] gap-1.5"
      : "h-9 px-3 text-[13px] gap-2";

  return (
    <div
      className={cn(
        "group/native-select relative min-w-0 max-w-full has-[button:disabled]:opacity-50",
        className?.includes("w-full") ? "w-full" : "w-fit",
      )}
      data-slot="native-select-wrapper"
    >
      <Select
        value={currentEncoded}
        defaultValue={!isControlled ? fallbackValue : undefined}
        disabled={disabled}
        name={name}
        required={required}
        open={open}
        onOpenChange={setOpen}
        onValueChange={(nextEncoded) => {
          const decoded = decodeValue(nextEncoded);
          onChange?.({
            target: { value: decoded, name: name ?? "" },
            currentTarget: { value: decoded, name: name ?? "" },
          } as React.ChangeEvent<HTMLSelectElement>);
        }}
      >
        <SelectTrigger
          ref={bindTrigger}
          id={id}
          title={title}
          aria-label={ariaLabel}
          aria-labelledby={ariaLabelledBy}
          aria-invalid={ariaInvalid}
          data-native-select="true"
          data-size={size}
          className={cn(
            "studio-select-control w-full min-w-0 justify-between",
            sizeClasses,
            className,
          )}
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent
          portalContainer={dialog}
          position="popper"
          sideOffset={5}
          collisionPadding={10}
          className="studio-control-menu max-h-72"
          onCloseAutoFocus={(event) => {
            if (!dialog?.open) return;
            event.preventDefault();
            window.setTimeout(() => {
              if (dialog.open && triggerRef.current?.isConnected) triggerRef.current.focus({ preventScroll: true });
            }, 0);
          }}
        >
          {entries.map((entry) =>
            entry.kind === "group" ? (
              <SelectGroup key={entry.key}>
                <SelectLabel>{entry.label}</SelectLabel>
                {entry.options.map((opt) => (
                  <SelectItem key={opt.key} value={opt.value} disabled={opt.disabled}>
                    {opt.label}
                  </SelectItem>
                ))}
              </SelectGroup>
            ) : (
              <SelectItem key={entry.key} value={entry.value} disabled={entry.disabled}>
                {entry.label}
              </SelectItem>
            ),
          )}
        </SelectContent>
      </Select>
    </div>
  );
}

function NativeSelectOption({
  className,
  ...props
}: React.ComponentProps<"option">) {
  return (
    <option
      data-slot="native-select-option"
      className={cn("bg-[Canvas] text-[CanvasText]", className)}
      {...props}
    />
  );
}

function NativeSelectOptGroup({
  className,
  ...props
}: React.ComponentProps<"optgroup">) {
  return (
    <optgroup
      data-slot="native-select-optgroup"
      className={cn("bg-[Canvas] text-[CanvasText]", className)}
      {...props}
    />
  );
}

export { NativeSelect, NativeSelectOptGroup, NativeSelectOption };
