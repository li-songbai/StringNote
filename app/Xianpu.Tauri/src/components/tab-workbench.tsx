import { invoke } from "@tauri-apps/api/core";
import { Music2 } from "lucide-react";
import { useState, type ComponentProps } from "react";
import { TabEditor } from "@/components/tab-editor";
import { StudioDialog, StudioInlineView, type DialogFeedback } from "@/components/studio-dialog";

export function TabWorkbench({ close, feedback, inline = false, backLabel = "返回谱面", ...editor }: ComponentProps<typeof TabEditor> & {
  feedback?: DialogFeedback;
  inline?: boolean;
  backLabel?: string;
}) {
  const [innerBusy, setInnerBusy] = useState(false);
  const locked = editor.busy || innerBusy;
  function dismiss() {
    if (locked) return;
    void invoke("stop_tab_preview").catch((error) => editor.message(String(error), true));
    close();
  }

  if (inline) {
    return (
      <StudioInlineView
        label="编辑六线谱"
        backLabel={backLabel}
        busy={locked}
        feedback={feedback}
        onBack={dismiss}
      >
        <div className="tab-workbench flex min-h-0 flex-1 flex-col overflow-hidden bg-card">
          <TabEditor {...editor} onBusyChange={setInnerBusy} close={dismiss} />
        </div>
      </StudioInlineView>
    );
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
