import { save, type SaveDialogOptions } from "@tauri-apps/plugin-dialog";
import { isAndroidUi } from "./android";

export function isCancelledAndroidSave(error: unknown): boolean {
  const message = error instanceof Error ? error.message
    : typeof error === "string" ? error : "";
  // Tauri's Android ACTION_CREATE_DOCUMENT reports RESULT_CANCELED as a
  // rejection. Preserve the desktop null contract and don't hide I/O errors.
  return /(?:^|:\s*)File picker cancelled\.?$/i.test(message.trim());
}

export async function chooseSaveDestination(options: SaveDialogOptions): Promise<string | null> {
  try {
    return await save(options);
  } catch (error) {
    if (isAndroidUi() && isCancelledAndroidSave(error)) return null;
    throw error;
  }
}
