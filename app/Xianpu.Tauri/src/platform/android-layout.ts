import { useSyncExternalStore } from "react";
import { usePlatform } from "@/platform";

type AndroidLayout = "phone" | "short" | "medium" | "expanded";
const short = "(max-height: 479.98px)";
const narrow = "(max-width: 599.98px)";
const medium = "(max-width: 839.98px)";

function subscribe(change: () => void) {
  const queries = [short, narrow, medium].map((query) => matchMedia(query));
  queries.forEach((query) => query.addEventListener("change", change));
  return () => queries.forEach((query) => query.removeEventListener("change", change));
}

function getSnapshot(): AndroidLayout {
  if (matchMedia(narrow).matches) return "phone";
  if (matchMedia(short).matches) return "short";
  if (matchMedia(medium).matches) return "medium";
  return "expanded";
}

export function useAndroidLayout(): AndroidLayout | undefined {
  const { androidPractice } = usePlatform();
  const layout = useSyncExternalStore(subscribe, getSnapshot, () => "expanded" as const);
  return androidPractice ? layout : undefined;
}

const splitLearning = "(orientation: landscape) and (max-height: 479.98px) and (min-width: 620px)";
function subscribeSplitLearning(change: () => void) {
  const query = matchMedia(splitLearning);
  query.addEventListener("change", change);
  return () => query.removeEventListener("change", change);
}
function getSplitLearning() { return matchMedia(splitLearning).matches; }
function noSplitLearning() { return false; }

export function useAndroidLearningSplit() {
  const { androidPractice } = usePlatform();
  const fits = useSyncExternalStore(subscribeSplitLearning, getSplitLearning, noSplitLearning);
  return androidPractice && fits;
}

/** Scroll only the nearest workspace scroll container, never bubbling to #root/window. */
export function scrollWithinViewport(target: Element | null | undefined) {
  if (!target) return;
  const scroller = target.closest<HTMLElement>("[data-android-landscape-stage]") ?? target.closest<HTMLElement>("main");
  if (!scroller) return;
  const margin = parseFloat(getComputedStyle(target).scrollMarginTop) || 0;
  const delta = target.getBoundingClientRect().top - scroller.getBoundingClientRect().top - margin;
  scroller.scrollTop = Math.max(0, scroller.scrollTop + delta);
}