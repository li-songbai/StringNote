export type AndroidOverlayViewport = { height: number; offsetTop: number };

export function androidOverlayBounds(viewport: AndroidOverlayViewport | null | undefined, fallbackHeight: number) {
  const usableHeight = viewport && Number.isFinite(viewport.height) && viewport.height > 0
    ? viewport.height : fallbackHeight;
  const height = Math.max(1, Number.isFinite(usableHeight) ? usableHeight : 1);
  const top = viewport && Number.isFinite(viewport.offsetTop) ? Math.max(0, viewport.offsetTop) : 0;
  return { height, top };
}

export function installAndroidOverlayViewport() {
  const style = document.documentElement.style;
  const viewport = window.visualViewport;
  const update = () => {
    const { height, top } = androidOverlayBounds(viewport, window.innerHeight);
    style.setProperty("--android-overlay-height", `${height}px`);
    style.setProperty("--android-overlay-top", `${top}px`);
  };
  update();
  window.addEventListener("resize", update);
  viewport?.addEventListener("resize", update);
  viewport?.addEventListener("scroll", update);
  return () => {
    window.removeEventListener("resize", update);
    viewport?.removeEventListener("resize", update);
    viewport?.removeEventListener("scroll", update);
    style.removeProperty("--android-overlay-height");
    style.removeProperty("--android-overlay-top");
  };
}
