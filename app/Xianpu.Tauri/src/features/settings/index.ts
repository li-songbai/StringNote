/**
 * P1-5 Batch 5 · Settings & Preferences feature domain barrel.
 *
 * Groups device preference storage/migration, platform capability fallbacks,
 * theme persistence, update resolution, and settings view components.
 */

export * from "@/services/preferences";
export * from "@/theme";
export * from "@/update-check";
export { SettingsPanel, type SettingsPanelProps } from "@/components/settings-panel";
