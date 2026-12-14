import { invoke } from "@tauri-apps/api/core";
import { Music2, X } from "lucide-react";
import { useLayoutEffect, useRef } from "react";
import type { ComponentProps } from "react";
import { Button } from "@/components/ui/button";
import { TabEditor } from "@/components/tab-editor";
import type { DialogFeedback } from "@/components/studio-dialog";

export function TabWorkbench({ close, feedback, ...editor }: ComponentProps<typeof TabEditor> & {
  feedback?: DialogFeedback;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const initialFeedback = useRef(feedback);
  useLayoutEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => { element?.close(); };
  }, []);

  function dismiss() {
    if (editor.busy) return;
    void invoke("stop_tab_preview").catch((error) => editor.message(String(error), true));
    close();
  }

  return <dialog ref={dialog} className="tab-workbench" aria-labelledby="tab-workbench-title"
    onKeyDown={(event) => {
      if (event.key !== "Escape" || event.nativeEvent.isComposing || event.defaultPrevented
        || !(event.target instanceof Node) || !event.currentTarget.contains(event.target)
        || event.currentTarget.querySelector('[role="listbox"][data-state="open"], [role="menu"][data-state="open"]')) return;
      event.preventDefault();
      dismiss();
    }}
    onCancel={(event) => {
      event.preventDefault();
      if (!event.currentTarget.querySelector('[role="listbox"][data-state="open"], [role="menu"][data-state="open"]')) dismiss();
    }}>
    <header className="tab-workbench-header">
      <span className="studio-dialog-emblem"><Music2 aria-hidden="true" /></span>
      <h2 id="tab-workbench-title">编辑六线谱</h2>
      <Button type="button" variant="ghost" size="icon" aria-label="关闭六线谱编辑器"
        disabled={editor.busy} onClick={dismiss}><X /></Button>
    </header>
    {feedback?.error && feedback !== initialFeedback.current && <p className="studio-editor-error" role="alert">{feedback.text}</p>}
    <TabEditor {...editor} close={dismiss} />
  </dialog>;
}
