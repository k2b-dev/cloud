/**
 * Single source of truth for the workspace layout.
 *
 * Every list of applications, images, or packages in this repository is
 * derived from `workspaces.packages` in the root `package.json` through this
 * module. Do not maintain hand-written copies; `bun scripts/check.ts app-set`
 * enforces that Compose files and workflows agree with it.
 *
 *   bun scripts/workspace.ts apps      # application ids, one per line
 *   bun scripts/workspace.ts images    # image names for the release set (JSON)
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";

export const workspaceRoot = join(import.meta.dir, "..");

type RootPackage = { workspaces?: { packages?: string[] } };
type WorkspaceManifest = { name?: string; version?: string; private?: boolean };

/** Folders that hold the platform's code: the libraries, every Cloud service, the `cld` host and Speedtest. */
export const packageRoots = ["packages", "apps/cloud/services", "apps/cloud/cli", "apps/speedtest"];

/** Folders of the standalone websites: Cloud Login, Notes and the tools site. */
export const siteRoots = ["apps/cloud/pwas", "apps/notes", "apps/tools"];

/**
 * Private workspaces that nobody releases yet: no image, no npm package and no part of a Cloud release, so a change
 * needs no entry in `.changeset/`. An application on this list runs in development only: `compose.prod.yml` leaves it
 * out, its ID is not reserved, and `bun scripts/check.ts app-set` holds that. A workspace leaves this list with the pull request that releases it.
 */
export const unreleasedWorkspaces = ["apps/tools", "packages/luma", "apps/cloud/services/files"];

const servicesDir = "apps/cloud/services/";
const librariesDir = "packages/";
const libraryIds = new Set(["cloud", "editor", "luma", "ssr", "stdlib", "ui"]);
/** Workspaces of `packageRoots` whose folder does not end in their id. */
const toolDirs: Record<string, string> = { "cloud-cli": "apps/cloud/cli", speedtest: "apps/speedtest" };

/** Every folder with a workspace manifest: the `folder/*` patterns of the root `package.json`, expanded. */
export const workspaceManifests = (root = workspaceRoot): string[] => {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as RootPackage;
  return (pkg.workspaces?.packages ?? [])
    .flatMap((entry) => {
      if (!entry.endsWith("/*")) return [entry];
      const parent = entry.slice(0, -2);
      if (!existsSync(join(root, parent))) return [];
      return readdirSync(join(root, parent))
        .map((name) => `${parent}/${name}`)
        .filter((dir) => existsSync(join(root, dir, "package.json")));
    })
    .toSorted();
};

/**
 * Every workspace that owns the files below it. `apps/cloud` has a manifest for the product version, but its
 * services, sites and documentation are workspaces of their own, so it is not one of these.
 */
export const workspacePackages = (root = workspaceRoot): string[] =>
  workspaceManifests(root).filter((dir, _, dirs) => !dirs.some((other) => other.startsWith(`${dir}/`)));

/** Splits `apps/cloud/services/mail/src/x.ts` into the package id `mail` and `src/x.ts`; `undefined` outside `packageRoots`. */
export const packagePath = (path: string): { id: string; file: string } | undefined => {
  for (const [id, dir] of Object.entries(toolDirs))
    if (path === dir || path.startsWith(`${dir}/`)) return { id, file: path.slice(dir.length + 1) };
  const parent = [servicesDir, librariesDir].find((dir) => path.startsWith(dir));
  const [id, ...rest] = parent ? path.slice(parent.length).split("/") : [];
  return id ? { id, file: rest.join("/") } : undefined;
};

/** Whether a repository path lies in one of these folders of a package, as `packages/ui/src/x.ts` lies in `src`. */
export const inPackageFolder = (path: string, ...folders: string[]): boolean => {
  const file = packagePath(path)?.file;
  return file !== undefined && folders.some((folder) => file.startsWith(`${folder}/`));
};

/** Repository folder of a library, a Cloud service, the `cld` host or Speedtest. */
export const packageDir = (id: string): string => toolDirs[id] ?? `${libraryIds.has(id) ? librariesDir : servicesDir}${id}`;

/** Id of every library, Cloud service and tool, alphabetically. */
export const packageIds = (root = workspaceRoot): string[] =>
  workspacePackages(root)
    .flatMap((dir) => packagePath(dir)?.id ?? [])
    .toSorted();

/** Application ids in a stable order: `gateway`, `core`, then the rest alphabetically. */
export const appIds = (root = workspaceRoot): string[] => {
  const ids = workspacePackages(root)
    .filter((dir) => dir.startsWith(servicesDir))
    .map((dir) => dir.slice(servicesDir.length));
  const ordered = ["gateway", "core"].filter((id) => ids.includes(id));
  return [...ordered, ...ids.filter((id) => !ordered.includes(id)).toSorted()];
};

/** Applications of a Cloud release, in the order of `appIds()`. The others run in development only. */
export const releasedAppIds = (root = workspaceRoot): string[] =>
  appIds(root).filter((id) => !unreleasedWorkspaces.includes(packageDir(id)));

/** Applications with an HTTP entrypoint; runner is an outbound-only lease consumer. */
export const httpAppIds = (root = workspaceRoot): string[] => appIds(root).filter((id) => id !== "runner");

/** GHCR image name (without registry and owner) for an application id. */
export const imageName = (appId: string): string => (appId === "gateway" || appId === "core" ? `cloud-${appId}` : `cloud-app-${appId}`);

/** Service name of an application in `apps/cloud/compose.dev.yml`. */
export const devServiceName = (appId: string): string => (appId === "gateway" || appId === "runner" ? appId : `app-${appId}`);

/** The private workspace that carries the Cloud product's version and changelog. */
export const productPackage = "@k2b/cloud-product";

export type ReleaseUnit = { name: string; dir: string; version: string; tagPrefix: string };

/**
 * Everything with its own version, changelog and Git tag: the Cloud product (`cloud-vX.Y.Z`) and each
 * published package (`npm-<directory>-vX.Y.Z`). Every other workspace ships as part of the product.
 */
export const releaseUnits = (root = workspaceRoot): ReleaseUnit[] =>
  workspaceManifests(root).flatMap((dir) => {
    const {
      name = dir,
      version = "",
      private: isPrivate,
    } = JSON.parse(readFileSync(join(root, dir, "package.json"), "utf8")) as WorkspaceManifest;
    if (name === productPackage) return [{ name, dir, version, tagPrefix: "cloud-v" }];
    return isPrivate ? [] : [{ name, dir, version, tagPrefix: `npm-${basename(dir)}-v` }];
  });

export type ReleaseImage = { image: string; dockerfile: string; appId?: string };

/** Every image of one Cloud release: its applications plus the website and the Cloud Login PWA. */
export const releaseImages = (): ReleaseImage[] => [
  ...releasedAppIds().map((appId) => ({
    image: imageName(appId),
    dockerfile: appId === "runner" ? "apps/cloud/services/runner/Dockerfile" : "apps/cloud/Dockerfile",
    appId,
  })),
  { image: "cloud-speedtest", dockerfile: "apps/speedtest/Dockerfile" },
  { image: "cloud-website", dockerfile: "apps/cloud/docs/Dockerfile" },
  { image: "cloud-pwa-auth", dockerfile: "apps/cloud/pwas/pwa-auth/Dockerfile" },
  { image: "cloud-notes", dockerfile: "apps/notes/Dockerfile" },
];

if (import.meta.main) {
  const command = Bun.argv[2];
  if (command === "apps") console.log(appIds().join("\n"));
  else if (command === "http-apps") console.log(httpAppIds().join("\n"));
  else if (command === "images") console.log(JSON.stringify(releaseImages()));
  else {
    console.error("usage: bun scripts/workspace.ts <apps|http-apps|images>");
    process.exit(2);
  }
}
