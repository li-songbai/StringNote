export type LibraryLayoutPreferences = {
  compact: boolean;
  wideCompose: boolean;
  wideOther: boolean;
};

// A wide sidebar preference is never a request to show the full-pane Android library.
export function librarySlotForLayout(singlePane: boolean, mode: string): keyof LibraryLayoutPreferences {
  return singlePane ? "compact" : mode === "compose" ? "wideCompose" : "wideOther";
}

export function isLibraryOpenInLayout(preferences: LibraryLayoutPreferences, singlePane: boolean, mode: string): boolean {
  return preferences[librarySlotForLayout(singlePane, mode)];
}
