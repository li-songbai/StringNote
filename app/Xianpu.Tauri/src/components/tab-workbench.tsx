import { invoke } from "@tauri-apps/api/core";
import { Music2 } from "lucide-react";
import { useState, type ComponentProps } from "react";
import { TabEditor } from "@/components/tab-editor";
import { StudioDialog, type DialogFeedback } from "@/components/studio-dialog";

export function TabWorkbench({ close, feedback, ...editor }: ComponentProps<typeof TabEditor> & {
  feedback?: DialogFeedback;
}) {
  const [innerBusy, setInnerBusy] = useState(false);
  const locked = editor.busy || innerBusy;
  function dismiss() {
    if (locked) return;
    void invoke("stop_tab_preview").catch((error) => editor.message(String(error), true));
    close();
  }

  return (
    <StudioDialog
      label="编辑六线谱"
      icon={Music2}
      close={dismiss}
      className="tab-workbench"
      editor={{ busy: locked, feedback }}
    >
      <TabEditor {...editor} onBusyChange={setInnerBusy} close={dismiss} />
    </StudioDialog>
  );
}
