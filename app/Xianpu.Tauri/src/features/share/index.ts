/**
 * P1-5 Batch 5 · Share & Transfer feature domain barrel.
 *
 * Groups LAN receiver lifecycle/cleanup, share code/stealth encoding,
 * QR/share-card encoding & decoding, and nearby foreground transfer surfaces.
 */

export {
  createLanReceiverSessionController,
  type LanInviteSession,
  type LanReceiverSessionController,
  type LanSessionPorts,
  type ReleaseMulticastLock,
} from "@/services/lan-session";
export * from "@/share-code";
export { SharePanel } from "@/components/share-panel";
export { LanSharePanel } from "@/components/lan-share-panel";
export {
  NearbyIncomingPrompt,
  NearbyProvider,
  NearbyTransferSurface,
  type NearbySource,
} from "@/components/nearby-foreground";
