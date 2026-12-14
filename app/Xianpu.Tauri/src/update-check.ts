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
};

export type NativeUpdateHandle = {
  version: string;
  body?: string;
  date?: string;
  downloadAndInstall: (onProgress?: (percent: number | null) => void) => Promise<void>;
  relaunch: () => Promise<void>;
};

export async function checkNativeUpdater(): Promise<NativeUpdateHandle | null> {
  try {
    const [{ check }, { relaunch }] = await Promise.all([
      import("@tauri-apps/plugin-updater"),
      import("@tauri-apps/plugin-process"),
    ]);
    const update = await check();
    if (!update) return null;
    return {
      version: update.version,
      body: update.body ?? undefined,
      date: update.date ?? undefined,
      async downloadAndInstall(onProgress) {
        let total = 0;
        let downloaded = 0;
        await update.downloadAndInstall((event) => {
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
      relaunch: async () => { await relaunch(); },
    };
  } catch {
    return null;
  }
}

export async function checkGithubReleaseUpdate(
  currentVersion: string,
  options?: { includePrerelease?: boolean; signal?: AbortSignal },
): Promise<ReleaseUpdateInfo> {
  const headers = { Accept: "application/vnd.github+json" };
  const base = `https://api.github.com/repos/${GITHUB_RELEASES_OWNER}/${GITHUB_RELEASES_REPO}`;
  let release: GithubReleasePayload | undefined;

  if (!options?.includePrerelease) {
    const res = await fetch(`${base}/releases/latest`, { headers, signal: options?.signal });
    if (res.ok) {
      release = (await res.json()) as GithubReleasePayload;
    } else if (res.status !== 404) {
      throw new Error(`GitHub API 返回 HTTP ${res.status}`);
    }
  }

  if (!release) {
    const res = await fetch(`${base}/releases?per_page=10`, { headers, signal: options?.signal });
    if (!res.ok) throw new Error(`GitHub API 返回 HTTP ${res.status}`);
    const list = (await res.json()) as GithubReleasePayload[];
    release = list.find((item) => !item.draft && (options?.includePrerelease || !item.prerelease));
  }

  if (!release?.tag_name) {
    throw new Error("未找到可用的 GitHub Release 发布记录。");
  }

  const latestVersion = release.tag_name.replace(/^v/i, "");
  return {
    hasUpdate: compareSemver(latestVersion, currentVersion) > 0,
    currentVersion: currentVersion.replace(/^v/i, ""),
    latestVersion,
    releaseName: release.name || release.tag_name,
    releaseNotes: (release.body || "").trim(),
    htmlUrl: release.html_url || `https://github.com/${GITHUB_RELEASES_OWNER}/${GITHUB_RELEASES_REPO}/releases`,
    publishedAt: release.published_at || "",
    prerelease: Boolean(release.prerelease),
  };
}
