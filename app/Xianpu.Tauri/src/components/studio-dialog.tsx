import { PencilLine, SlidersHorizontal, TriangleAlert, X } from "lucide-react";
import { useId, useLayoutEffect, useRef, type ReactNode } from "react";
import { Button } from "@/components/ui/button";

export type DialogFeedback = { text: string; error: boolean };

export function StudioDialog({
  label,
  close,
  children,
  editor,
  returnToScore = false,
  appearance,
  size,
  layout = "scroll",
  closeOnBackdrop = true,
  closeOnEscape = true,
  description,
  className,
  icon,
  feedback = editor?.feedback,
}: {
  label: string;
  close: () => void;
  returnToScore?: boolean;
  appearance?: "settings" | "danger";
  size?: "editor" | "tool" | "score" | "wide" | "workbench";
  layout?: "scroll" | "fixed";
  closeOnBackdrop?: boolean;
  closeOnEscape?: boolean;
  description?: string;
  icon?: typeof PencilLine;
  className?: string;
  children: ReactNode;
  editor?: { busy: boolean; feedback?: DialogFeedback };
  feedback?: DialogFeedback;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const backdropPress = useRef(false);
  const titleId = useId();
  const captionIcon = appearance === "danger" ? TriangleAlert : appearance === "settings" ? SlidersHorizontal : returnToScore ? PencilLine : null;
  const CaptionIcon = icon ?? captionIcon;
  const initialFeedback = useRef(feedback);
  const error = feedback?.error && feedback !== initialFeedback.current ? feedback.text : undefined;
  const dismiss = () => { if (!editor?.busy) close(); };
  const sizeClass = size === "tool"
    ? "studio-tool-dialog"
    : size === "score"
      ? "studio-score-dialog"
      : size === "wide"
        ? "studio-wide-dialog"
        : size === "workbench"
          ? "tab-workbench"
          : size === "editor"
            ? "studio-editor-dialog"
            : undefined;
  useLayoutEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => { dialog?.close(); };
  }, []);
  return <dialog ref={ref} aria-label={editor ? undefined : label} aria-labelledby={editor ? titleId : undefined}
    aria-describedby={editor && description ? `${titleId}-description` : undefined} data-appearance={appearance}
    className={[
      "studio-dialog",
      editor && "studio-editor-dialog",
      returnToScore && editor && "studio-score-dialog",
      sizeClass,
      layout === "fixed" && "studio-dialog-fixed",
      className,
    ].filter(Boolean).join(" ")}
    onPointerDownCapture={(event) => {
      if (!closeOnBackdrop) { backdropPress.current = false; return; }
      const bounds = event.currentTarget.getBoundingClientRect();
      backdropPress.current = event.isPrimary && event.button === 0 && event.target === event.currentTarget
        && (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom);
    }}
    onPointerCancel={() => { backdropPress.current = false; }}
    onClick={(event) => {
      const startedOnBackdrop = backdropPress.current;
      backdropPress.current = false;
      // A click retargeted to the dialog after selecting text inside it is not a dismissal.
      if (!closeOnBackdrop || !startedOnBackdrop || event.detail === 0 || event.target !== event.currentTarget) return;
      const bounds = event.currentTarget.getBoundingClientRect();
      if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) dismiss();
    }}
    onKeyDown={(event) => {
      if (event.key !== "Escape" || event.nativeEvent.isComposing || event.defaultPrevented
        || !(event.target instanceof Node) || !event.currentTarget.contains(event.target)
        || event.currentTarget.querySelector('[role="listbox"][data-state="open"], [role="menu"][data-state="open"]')) return;
      event.preventDefault();
      if (closeOnEscape) dismiss();
    }}
    onCancel={(event) => {
      event.preventDefault();
      if (closeOnEscape && !event.currentTarget.querySelector('[role="listbox"][data-state="open"], [role="menu"][data-state="open"]')) dismiss();
    }}>
    {editor && <header className="studio-editor-dialog-header">
      {CaptionIcon && <span className="studio-dialog-emblem"><CaptionIcon aria-hidden="true" /></span>}
      <div className="studio-dialog-heading">
        <h2 id={titleId}>{label.replace(/…$/, "")}</h2>
        {description && <p id={`${titleId}-description`}>{description}</p>}
      </div>
      {returnToScore ? (
        <Button type="button" size="sm" variant="outline" disabled={editor.busy} onClick={dismiss}>
          <X aria-hidden="true" /> 返回谱面
        </Button>
      ) : (
        <Button type="button" size="icon-sm" variant="ghost" aria-label="关闭弹窗" disabled={editor.busy} onClick={dismiss}>
          <X aria-hidden="true" />
        </Button>
      )}
    </header>}
    {error && <p className="studio-editor-error" role="alert">{error}</p>}
    {children}
  </dialog>;
}
