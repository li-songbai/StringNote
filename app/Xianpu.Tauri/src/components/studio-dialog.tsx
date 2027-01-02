import { ArrowLeft, PencilLine, SlidersHorizontal, TriangleAlert, X } from "lucide-react";
import { createContext, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";

export type DialogFeedback = { text: string; error: boolean };

const StudioDialogDismissContext = createContext<(() => void) | null>(null);

export function useStudioDialogDismiss(fallback: () => void): () => void {
  return useContext(StudioDialogDismissContext) ?? fallback;
}

type InspectorHostContextValue = {
  host: HTMLElement | null;
  mobile: boolean;
  activeId: string | null;
  register: (id: string) => () => void;
};

const StudioInspectorHostContext = createContext<InspectorHostContextValue>({
  host: null,
  mobile: false,
  activeId: null,
  register: () => () => {},
});

export function StudioInspectorHostProvider({
  host,
  mobile,
  onCountChange,
  children,
}: {
  host: HTMLElement | null;
  mobile: boolean;
  onCountChange?: (count: number) => void;
  children: ReactNode;
}) {
  const [stack, setStack] = useState<string[]>([]);
  const onCountChangeRef = useRef(onCountChange);
  onCountChangeRef.current = onCountChange;
  useEffect(() => {
    onCountChangeRef.current?.(stack.length);
  }, [stack.length]);
  const register = useRef((id: string) => {
    setStack((prev) => (prev[prev.length - 1] === id ? prev : [...prev.filter((item) => item !== id), id]));
    return () => {
      setStack((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : prev));
    };
  }).current;
  const activeId = stack.length ? stack[stack.length - 1] : null;
  const ctxValue = useMemo(
    () => ({ host, mobile, activeId, register }),
    [host, mobile, activeId, register],
  );
  return (
    <StudioInspectorHostContext.Provider value={ctxValue}>
      {children}
    </StudioInspectorHostContext.Provider>
  );
}

const ACTIVATABLE_TRIGGER_SELECTOR = 'button, [role="button"], summary, a[href]';

let returnedDialogFocusGuard: { element: HTMLElement; cleanup: () => void } | null = null;

function clearReturnedDialogFocusGuard() {
  if (!returnedDialogFocusGuard) return;
  const active = returnedDialogFocusGuard;
  returnedDialogFocusGuard = null;
  active.cleanup();
}

/**
 * Marks a trigger button that just received restored focus after a dialog or
 * inspector closed. Keeps native keyboard focus on the trigger (so Tab order
 * and Enter activation remain intact) while preventing the very first Space
 * press from accidentally re-clicking the old trigger button (UI-06).
 */
export function markReturnedDialogFocus(target: HTMLElement) {
  clearReturnedDialogFocusGuard();
  const trigger = target.closest<HTMLElement>(ACTIVATABLE_TRIGGER_SELECTOR);
  if (!trigger) return;
  const doc = trigger.ownerDocument;
  const onBlur = () => clearReturnedDialogFocusGuard();
  const onPointerDown = () => clearReturnedDialogFocusGuard();
  const onEnterOrNav = (event: KeyboardEvent) => {
    if (event.code !== "Space") clearReturnedDialogFocusGuard();
  };
  trigger.addEventListener("blur", onBlur, { once: true });
  doc.addEventListener("pointerdown", onPointerDown, { capture: true, once: true });
  trigger.addEventListener("keydown", onEnterOrNav, { once: true });
  returnedDialogFocusGuard = {
    element: trigger,
    cleanup: () => {
      trigger.removeEventListener("blur", onBlur);
      doc.removeEventListener("pointerdown", onPointerDown, true);
      trigger.removeEventListener("keydown", onEnterOrNav);
    },
  };
}

/**
 * Checks whether a Space keydown landed on a trigger that just received
 * restored focus from a closed dialog. If so, clears the one-shot guard and
 * suppresses any native Space keyup click on that trigger.
 */
export function consumePostDialogSpaceGuard(target: EventTarget | null): boolean {
  if (!returnedDialogFocusGuard || !(target instanceof Node)) return false;
  const guarded = returnedDialogFocusGuard.element;
  if (!guarded.contains(target)) return false;
  clearReturnedDialogFocusGuard();
  const doc = guarded.ownerDocument;
  const suppressKeyUp = (event: KeyboardEvent) => {
    if (event.code !== "Space") return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  doc.addEventListener("keyup", suppressKeyUp, { capture: true, once: true });
  window.setTimeout(() => doc.removeEventListener("keyup", suppressKeyUp, true), 600);
  return true;
}

function hasOpenNestedPopup(root: HTMLElement): boolean {
  const selector =
    '[role="listbox"][data-state="open"], [role="menu"][data-state="open"], [data-slot="popover-content"][data-state="open"]';
  return Boolean(root.querySelector(selector) || root.ownerDocument.querySelector(selector));
}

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
  dirty = false,
  dirtyPrompt = "当前有未保存的修改，确定放弃修改吗？",
  description,
  className,
  icon,
  feedback = editor?.feedback,
}: {
  label: string;
  close: () => void;
  returnToScore?: boolean;
  appearance?: "settings" | "danger" | "notice" | "confirm";
  size?: "confirm" | "editor" | "tool" | "score" | "wide" | "workbench";
  layout?: "scroll" | "fixed";
  closeOnBackdrop?: boolean;
  closeOnEscape?: boolean;
  dirty?: boolean;
  dirtyPrompt?: string;
  description?: string;
  icon?: typeof PencilLine;
  className?: string;
  children: ReactNode;
  editor?: { busy: boolean; feedback?: DialogFeedback };
  feedback?: DialogFeedback;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const backdropPress = useRef(false);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const titleId = useId();
  const showEmblem = appearance === "danger" || appearance === "notice";
  const captionIcon = appearance === "danger" ? TriangleAlert : appearance === "settings" ? SlidersHorizontal : returnToScore ? PencilLine : null;
  const CaptionIcon = showEmblem ? (icon ?? captionIcon) : null;
  const initialFeedback = useRef(feedback);
  const error = feedback?.error && feedback !== initialFeedback.current ? feedback.text : undefined;
  useEffect(() => {
    if (!dirty) setConfirmDiscard(false);
  }, [dirty]);
  const dismiss = () => {
    if (editor?.busy) return;
    if (dirty && !confirmDiscard) {
      setConfirmDiscard(true);
      return;
    }
    setConfirmDiscard(false);
    close();
  };
  const dismissRef = useRef(dismiss);
  dismissRef.current = dismiss;
  const confirmDiscardRef = useRef(confirmDiscard);
  confirmDiscardRef.current = confirmDiscard;
  useEffect(() => {
    const onWindowEscape = (event: KeyboardEvent) => {
      const dialog = ref.current;
      if (
        !dialog?.open
        || event.key !== "Escape"
        || event.isComposing
        || event.defaultPrevented
        || hasOpenNestedPopup(dialog)
      ) {
        return;
      }
      const openDialogs = Array.from(dialog.ownerDocument.querySelectorAll("dialog[open]"));
      if (openDialogs[openDialogs.length - 1] !== dialog) return;
      const active = dialog.ownerDocument.activeElement;
      if (active && active !== dialog.ownerDocument.body && dialog.contains(active)) return;
      event.preventDefault();
      if (confirmDiscardRef.current) {
        setConfirmDiscard(false);
        return;
      }
      if (closeOnEscape) dismissRef.current();
    };
    window.addEventListener("keydown", onWindowEscape);
    return () => window.removeEventListener("keydown", onWindowEscape);
  }, [closeOnEscape]);
  const sizeClass = size === "confirm"
    ? "studio-confirm-dialog"
    : size === "tool"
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
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog?.showModal();
    if (dialog && (!document.activeElement || !dialog.contains(document.activeElement))) {
      dialog.focus({ preventScroll: true });
    }
    return () => {
      dialog?.close();
      const target = previousFocusRef.current;
      previousFocusRef.current = null;
      if (!target) return;
      if (document.activeElement === target) {
        markReturnedDialogFocus(target);
      }
      requestAnimationFrame(() => {
        const active = document.activeElement;
        if ((!active || active === document.body) && target.isConnected && !target.closest("[inert]")) {
          target.focus({ preventScroll: true });
          markReturnedDialogFocus(target);
        } else if (active === target) {
          markReturnedDialogFocus(target);
        }
      });
    };
  }, []);
  return <dialog ref={ref} tabIndex={-1} aria-label={editor ? undefined : label} aria-labelledby={editor ? titleId : undefined}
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
        || hasOpenNestedPopup(event.currentTarget)) return;
      event.preventDefault();
      if (confirmDiscard) {
        setConfirmDiscard(false);
        return;
      }
      if (closeOnEscape) dismiss();
    }}
    onCancel={(event) => {
      event.preventDefault();
      if (confirmDiscard) {
        setConfirmDiscard(false);
        return;
      }
      if (closeOnEscape && !hasOpenNestedPopup(event.currentTarget)) dismiss();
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
    {confirmDiscard && (
      <div role="alert" className="flex flex-none flex-wrap items-center justify-between gap-2 border-b border-amber-500/35 bg-amber-500/12 px-5 py-2.5 text-xs">
        <span className="font-medium text-foreground">{dirtyPrompt}</span>
        <div className="flex items-center gap-1.5">
          <Button type="button" size="xs" variant="outline" autoFocus onClick={() => setConfirmDiscard(false)}>继续编辑</Button>
          <Button type="button" size="xs" variant="destructive" onClick={() => { setConfirmDiscard(false); close(); }}>放弃修改</Button>
        </div>
      </div>
    )}
    <StudioDialogDismissContext.Provider value={dismiss}>
      {children}
    </StudioDialogDismissContext.Provider>
  </dialog>;
}

/** Unified compact confirmation dialog for destructive or irreversible actions (UX-25). */
export function ConfirmDialog({
  label,
  confirmLabel,
  cancelLabel = "取消",
  busy = false,
  confirmDisabled = false,
  feedback,
  close,
  onConfirm,
  children,
}: {
  label: string;
  confirmLabel: string;
  cancelLabel?: string;
  busy?: boolean;
  confirmDisabled?: boolean;
  feedback?: DialogFeedback;
  close: () => void;
  onConfirm: () => void | Promise<unknown>;
  children: ReactNode;
}) {
  return (
    <StudioDialog
      label={label}
      size="confirm"
      appearance="danger"
      editor={{ busy, feedback }}
      close={() => { if (!busy) close(); }}
    >
      <div className="grid gap-4 p-4">
        <div className="text-sm leading-relaxed text-foreground">{children}</div>
        <div className="flex justify-end gap-2">
          <Button type="button" size="sm" variant="outline" autoFocus disabled={busy} onClick={close}>
            {cancelLabel}
          </Button>
          <Button type="button" size="sm" variant="destructive" disabled={busy || confirmDisabled} onClick={() => void onConfirm()}>
            {confirmLabel}
          </Button>
        </div>
      </div>
    </StudioDialog>
  );
}

/**
 * Non-blocking docked Right Inspector on desktop (UX-19); falls back to a fixed StudioDialog on narrow mobile screens.
 * Keeps the score paper visible and scrollable on the left while working on companion tools.
 */
export function StudioInspector({
  label,
  subtitle,
  mobile,
  wide = false,
  busy = false,
  dirty = false,
  dirtyPrompt = "当前有未保存的修改，确定放弃修改吗？",
  feedback,
  className,
  mobileClassName,
  close,
  children,
}: {
  label: string;
  subtitle?: string;
  mobile?: boolean;
  wide?: boolean;
  busy?: boolean;
  dirty?: boolean;
  dirtyPrompt?: string;
  feedback?: DialogFeedback;
  className?: string;
  mobileClassName?: string;
  close: () => void;
  children: ReactNode;
}) {
  const hostCtx = useContext(StudioInspectorHostContext);
  const { host, mobile: hostMobile, activeId, register } = hostCtx;
  const useMobileDialog = mobile ?? hostMobile;
  const asideRef = useRef<HTMLElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const titleId = useId();
  const inspectorId = useId();
  const initialFeedback = useRef(feedback);
  const error = feedback?.error && feedback !== initialFeedback.current ? feedback.text : undefined;
  const isTop = activeId === null || activeId === inspectorId;

  useEffect(() => {
    if (!dirty) setConfirmDiscard(false);
  }, [dirty]);

  // Register once per mounted inspector without depending on the mutable context object (prevents render loops).
  useEffect(() => {
    if (useMobileDialog || !host) return;
    return register(inspectorId);
  }, [useMobileDialog, host, register, inspectorId]);

  // Focus inspector once on mount and restore focus on unmount (never steal focus from popovers on re-render).
  useEffect(() => {
    if (useMobileDialog || !host) return;
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusTimer = requestAnimationFrame(() => {
      const aside = asideRef.current;
      if (!aside) return;
      const active = document.activeElement;
      if (!active || !aside.contains(active)) {
        aside.focus({ preventScroll: true });
      }
    });
    return () => {
      cancelAnimationFrame(focusTimer);
      const target = previousFocusRef.current;
      previousFocusRef.current = null;
      if (!target) return;
      requestAnimationFrame(() => {
        const active = document.activeElement;
        if (
          (!active || active === document.body || !active.isConnected)
          && target.isConnected
          && !target.closest("[inert]")
        ) {
          target.focus({ preventScroll: true });
          markReturnedDialogFocus(target);
        }
      });
    };
  }, [useMobileDialog, host]);

  const dismiss = () => {
    if (busy) return;
    if (dirty && !confirmDiscard) {
      setConfirmDiscard(true);
      return;
    }
    setConfirmDiscard(false);
    close();
  };
  const dismissRef = useRef(dismiss);
  dismissRef.current = dismiss;
  const confirmDiscardRef = useRef(confirmDiscard);
  confirmDiscardRef.current = confirmDiscard;

  useEffect(() => {
    if (useMobileDialog || !host || !isTop) return;
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.defaultPrevented) return;
      if (document.querySelector("dialog[open]")) return;
      if (document.querySelector('[role="listbox"][data-state="open"], [role="menu"][data-state="open"], [data-slot="popover-content"][data-state="open"]')) return;
      const target = event.target instanceof Element ? event.target : null;
      const insideAside = Boolean(target && asideRef.current?.contains(target));
      if (!insideAside && target?.closest("input, textarea, select, [contenteditable='true']")) return;
      event.preventDefault();
      if (confirmDiscardRef.current) {
        setConfirmDiscard(false);
        return;
      }
      dismissRef.current();
    };
    window.addEventListener("keydown", onWindowKeyDown);
    return () => window.removeEventListener("keydown", onWindowKeyDown);
  }, [hostCtx.host, isTop, useMobileDialog]);

  if (useMobileDialog || !host) {
    return (
      <StudioDialog
        label={label}
        description={subtitle}
        size={wide ? "score" : "tool"}
        layout="fixed"
        dirty={dirty}
        dirtyPrompt={dirtyPrompt}
        className={mobileClassName ?? className}
        editor={{ busy, feedback }}
        close={close}
      >
        {children}
      </StudioDialog>
    );
  }

  return createPortal(
    <aside
      ref={asideRef}
      tabIndex={-1}
      aria-labelledby={titleId}
      data-wide={wide || undefined}
      hidden={!isTop}
      className={["studio-inspector outline-none", className].filter(Boolean).join(" ")}
    >
      <header className="studio-inspector-header">
        <div className="min-w-0 flex-1">
          <h2 id={titleId} className="studio-inspector-title">{label.replace(/…$/, "")}</h2>
          {subtitle && <p className="studio-inspector-subtitle">{subtitle}</p>}
        </div>
        <Button type="button" size="icon-xs" variant="ghost" aria-label="收起侧板" title="关闭（Esc）" disabled={busy} onClick={dismiss}>
          <X className="size-4" aria-hidden="true" />
        </Button>
      </header>
      {error && <p className="studio-editor-error" role="alert">{error}</p>}
      {confirmDiscard && (
        <div role="alert" className="flex flex-none flex-wrap items-center justify-between gap-2 border-b border-amber-500/35 bg-amber-500/12 px-4 py-2 text-xs">
          <span className="font-medium text-foreground">{dirtyPrompt}</span>
          <div className="flex items-center gap-1.5">
            <Button type="button" size="xs" variant="outline" autoFocus onClick={() => setConfirmDiscard(false)}>继续编辑</Button>
            <Button type="button" size="xs" variant="destructive" onClick={() => { setConfirmDiscard(false); close(); }}>放弃修改</Button>
          </div>
        </div>
      )}
      <StudioDialogDismissContext.Provider value={dismiss}>
        {children}
      </StudioDialogDismissContext.Provider>
    </aside>,
    host,
  );
}

/** Inline full-canvas workspace sub-view with breadcrumb return bar (UX-23). */
export function StudioInlineView({
  label,
  backLabel = "返回",
  subtitle,
  busy = false,
  feedback,
  actions,
  onBack,
  children,
}: {
  label: string;
  backLabel?: string;
  subtitle?: string;
  busy?: boolean;
  feedback?: DialogFeedback;
  actions?: ReactNode;
  onBack: () => void;
  children: ReactNode;
}) {
  const titleId = useId();
  const initialFeedback = useRef(feedback);
  const error = feedback?.error && feedback !== initialFeedback.current ? feedback.text : undefined;
  const dismiss = () => { if (!busy) onBack(); };

  return (
    <section className="studio-inline-view" aria-labelledby={titleId}>
      <header className="studio-inline-view-header">
        <div className="flex min-w-0 items-center gap-2.5">
          <Button type="button" size="sm" variant="outline" className="h-7.5 shrink-0 gap-1 px-2.5 text-xs" disabled={busy} onClick={dismiss}>
            <ArrowLeft className="size-3.5" aria-hidden="true" />
            {backLabel}
          </Button>
          <div className="min-w-0">
            <h2 id={titleId} className="m-0 truncate text-sm font-semibold text-foreground">{label}</h2>
            {subtitle && <p className="m-0 truncate text-[11.5px] text-muted-foreground">{subtitle}</p>}
          </div>
        </div>
        {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
      </header>
      {error && <p className="studio-editor-error" role="alert">{error}</p>}
      <div className="studio-inline-view-body">
        <StudioDialogDismissContext.Provider value={dismiss}>
          {children}
        </StudioDialogDismissContext.Provider>
      </div>
    </section>
  );
}
