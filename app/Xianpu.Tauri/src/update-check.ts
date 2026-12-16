export const GITHUB_RELEASES_OWNER = "li-songbai";
export const GITHUB_RELEASES_REPO = "StringNote";

export type ReleaseUpdateInfo = {
  hasUpdate: boolean;
  currentVersion: string;
  latestVersion: string;
  releaseName: string;
  releaseNotes: string;
  htmlUrl: string;
  publishedAt: string;
  prerelease: boolean;
};

type ParsedSemver = {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
};

export function parseSemver(raw: string): ParsedSemver | null {
  const clean = raw.trim().replace(/^v/i, "");
  const match = /^(\d+)\.(\d+)(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/.exec(clean);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3] ?? 0),
    prerelease: match[4] ? match[4].split(".") : [],
  };
}

export function compareSemver(a: string, b: string): number {
  const left = parseSemver(a);
  const right = parseSemver(b);
  if (!left || !right) return a.localeCompare(b);
  if (left.major !== right.major) return left.major - right.major;
  if (left.minor !== right.minor) return left.minor - right.minor;
  if (left.patch !== right.patch) return left.patch - right.patch;
  if (!left.prerelease.length && !right.prerelease.length) return 0;
  if (!left.prerelease.length) return 1;
  if (!right.prerelease.length) return -1;
  const maxLen = Math.max(left.prerelease.length, right.prerelease.length);
  for (let i = 0; i < maxLen; i++) {
    const l = left.prerelease[i];
    const r = right.prerelease[i];
    if (l === undefined) return -1;
    if (r === undefined) return 1;
    const lNum = /^\d+$/.test(l) ? Number(l) : null;
    const rNum = /^\d+$/.test(r) ? Number(r) : null;
    if (lNum !== null && rNum !== null) {
      if (lNum !== rNum) return lNum - rNum;
    } else if (lNum !== null) {
      return -1;
    } else if (rNum !== null) {
      return 1;
    } else if (l !== r) {
      return l.localeCompare(r);
    }
  }
  return 0;
}

type GithubReleasePayload = {
  tag_name?: string;
  name?: string;
  body?: string;
  html_url?: string;
  published_at?: string;
  prerelease?: boolean;
  draft?: boolean;
  assets?: { name?: string; state?: string }[];
};

export type NativeUpdateHandle = {
  version: string;
  body?: string;
  date?: string;
  download: (onProgress?: (percent: number | null) => void) => Promise<void>;
  install: () => Promise<void>;
};

export async function checkNativeUpdater(): Promise<NativeUpdateHandle | null> {
  const { check } = await import("@tauri-apps/plugin-updater");
  const update = await check();
  if (!update) return null;
  return {
    version: update.version,
    body: update.body ?? undefined,
    date: update.date ?? undefined,
    async download(onProgress) {
      let total = 0;
      let downloaded = 0;
      await update.download((event) => {
        if (event.event === "Started") {
          total = event.data.contentLength ?? 0;
          onProgress?.(0);
        } else if (event.event === "Progress") {
          downloaded += event.data.chunkLength;
          onProgress?.(total > 0 ? Math.min(99, Math.round((downloaded / total) * 100)) : null);
        } else if (event.event === "Finished") {
          onProgress?.(100);
        }
      });
    },
    install: () => update.install(),
  };
}

const windowsTag = /^v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?)$/i;
const releasePage = `https://github.com/${GITHUB_RELEASES_OWNER}/${GITHUB_RELEASES_REPO}/releases`;

export function pickWindowsRelease(
  releases: GithubReleasePayload[],
  includePrerelease = false,
): GithubReleasePayload | undefined {
  let best: GithubReleasePayload | undefined;
  for (const release of releases) {
    const version = windowsTag.exec(release.tag_name ?? "")?.[1];
    if (!version || release.draft || (!includePrerelease && (release.prerelease || version.includes("-")))) continue;
    if (!release.assets?.some((asset) => asset.name === `StringNote-Setup-${version}-x64.exe`
      && (asset.state === undefined || asset.state === "uploaded"))) continue;
    if (!best || compareSemver(version, best.tag_name!) > 0) best = release;
  }
  return best;
}

export async function resolveDesktopUpdate(
  currentVersion: string,
  nativeCheck: () => Promise<NativeUpdateHandle | null> = checkNativeUpdater,
  githubCheck: () => Promise<ReleaseUpdateInfo> = () => checkGithubReleaseUpdate(currentVersion, { includePrerelease: currentVersion.includes("-") }),
): Promise<{ nativeUpdate: NativeUpdateHandle | null; info: ReleaseUpdateInfo }> {
  // A native updater result takes precedence and does not depend on GitHub API quota.
  // The installer signature is checked by Tauri at installation, not at this step.
  const update = await nativeCheck().catch(() => null);
  if (update) {
    const latestVersion = update.version.replace(/^v/i, "");
    return {
      nativeUpdate: update,
      info: {
        hasUpdate: true,
        currentVersion: currentVersion.replace(/^v/i, ""),
        latestVersion,
        releaseName: "弦笺",
        releaseNotes: update.body?.trim() ?? "",
        htmlUrl: windowsTag.test(latestVersion) ? `${releasePage}/tag/v${latestVersion}` : releasePage,
        publishedAt: update.date ?? "",
        prerelease: latestVersion.includes("-"),
      },
    };
  }
  return { nativeUpdate: null, info: await githubCheck() };
}

export async function checkGithubReleaseUpdate(
  currentVersion: string,
  options?: { includePrerelease?: boolean; signal?: AbortSignal },
): Promise<ReleaseUpdateInfo> {
  const headers = { Accept: "application/vnd.github+json" };
  const base = `https://api.github.com/repos/${GITHUB_RELEASES_OWNER}/${GITHUB_RELEASES_REPO}`;
  // A global latest release may contain only an Android APK or a Mac beta.
  // Consult releases with Windows installers rather than interpreting the global tag.
  let release: GithubReleasePayload | undefined;
  for (let page = 1; page <= 3 && !release; page++) {
    const res = await fetch(`${base}/releases?per_page=30&page=${page}`, { headers, signal: options?.signal });
    if (!res.ok) throw new Error(`GitHub API 返回 HTTP ${res.status}`);
    const list: GithubReleasePayload[] = await res.json();
    release = pickWindowsRelease(list, options?.includePrerelease);
    if (list.length < 30) break;
  }

  if (!release?.tag_name) {
    throw new Error("未找到带 Windows x64 安装包的发布记录。");
  }

  const latestVersion = release.tag_name.replace(/^v/i, "");
  return {
    hasUpdate: parseSemver(currentVersion) !== null && compareSemver(latestVersion, currentVersion) > 0,
    currentVersion: currentVersion.replace(/^v/i, ""),
    latestVersion,
    releaseName: release.name || release.tag_name,
    releaseNotes: (release.body || "").trim(),
    htmlUrl: release.html_url || `${releasePage}/tag/${release.tag_name}`,
    publishedAt: release.published_at || "",
    prerelease: Boolean(release.prerelease),
  };
}
