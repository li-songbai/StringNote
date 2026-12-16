import { invoke } from "@tauri-apps/api/core";

export type ReleaseMulticast = () => Promise<void>;
let multicastChanges: Promise<void> = Promise.resolve();
let multicastHolders = 0;
function multicastTransition<T>(action: () => Promise<T>): Promise<T> {
  const next = multicastChanges.then(action);
  multicastChanges = next.then(() => undefined, () => undefined);
  return next;
}

// Best-effort Android mDNS lease. Failure never disables QR/IP pairing.
export function acquireMulticast(active: () => boolean = () => true): Promise<ReleaseMulticast | undefined> {
  return multicastTransition(async () => {
    if (!active()) return undefined;
    // A pause may release the native lock while a previous JS lease unwinds.
    const ok = await invoke<boolean>("android_lan_multicast", { active: true }).catch(() => false);
    if (!ok) return undefined;
    ++multicastHolders;
    let held = true;
    return () => multicastTransition(async () => {
      if (!held) return;
      held = false;
      if (--multicastHolders === 0) await invoke("android_lan_multicast", { active: false }).catch(() => {});
    });
  });
}

export function renewMulticast(active: () => boolean): Promise<boolean> {
  return multicastTransition(() => active() && multicastHolders > 0
    ? invoke<boolean>("android_lan_multicast", { active: true }).catch(() => false)
    : Promise.resolve(false));
}
