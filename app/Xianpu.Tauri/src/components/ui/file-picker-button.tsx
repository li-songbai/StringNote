import { useRef, type ChangeEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import type { ComponentProps } from "react";

export function FilePickerButton({
  accept,
  disabled,
  onChange,
  children,
  className,
  variant = "outline",
  size = "sm",
  title,
  "aria-label": ariaLabel,
}: {
  accept?: string;
  disabled?: boolean;
  onChange: (event: ChangeEvent<HTMLInputElement>) => void;
  children: ReactNode;
  className?: string;
  variant?: ComponentProps<typeof Button>["variant"];
  size?: ComponentProps<typeof Button>["size"];
  title?: string;
  "aria-label"?: string;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={inputRef}
        type="file"
        accept={accept}
        disabled={disabled}
        className="sr-only"
        tabIndex={-1}
        onChange={onChange}
      />
      <Button
        type="button"
        variant={variant}
        size={size}
        disabled={disabled}
        className={className}
        title={title}
        aria-label={ariaLabel}
        onClick={() => inputRef.current?.click()}
      >
        {children}
      </Button>
    </>
  );
}
