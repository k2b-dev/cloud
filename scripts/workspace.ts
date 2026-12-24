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
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";

export const workspaceRoot = join(import.meta.dir, "..");

type RootPackage = { workspaces?: { packages?: string[] } };
type WorkspaceManifest = { name?: string; version?: string; private?: boolean };

/** Packages that live under `packages/` but are libraries or tools, not deployable applications. */
const nonApplicationPackages = new Set(["cloud", "ui", "ssr", "editor", "stdlib", "cloud-cli", "speedtest"]);

export const workspacePackages = (root = workspaceRoot): string[] => {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as RootPackage;
  return (pkg.workspaces?.packages ?? []).toSorted();
};

/** Every `packages/<id>` workspace id (applications, libraries, and tools), alphabetically. */
export const packageIds = (root = workspaceRoot): string[] =>
  workspacePackages(root)
    .filter((entry) => entry.startsWith("packages/"))
    .map((entry) => entry.slice("packages/".length));

/** Application ids in a stable order: `gateway`, `core`, then the rest alphabetically. */
export const appIds = (root = workspaceRoot): string[] => {
  const ids = packageIds(root).filter((id) => !nonApplicationPackages.has(id));
  const ordered = ["gateway", "core"].filter((id) => ids.includes(id));
  return [...ordered, ...ids.filter((id) => !ordered.includes(id)).toSorted()];
};

/** Applications with an HTTP entrypoint; runner is an outbound-only lease consumer. */
export const httpAppIds = (root = workspaceRoot): string[] => appIds(root).filter((id) => id !== "runner");

/** GHCR image name (without registry and owner) for an application id. */
export const imageName = (appId: string): string => (appId === "gateway" || appId === "core" ? `cloud-${appId}` : `cloud-app-${appId}`);

/** Service name of an application in `compose.dev.yml`. */
export const devServiceName = (appId: string): string => (appId === "gateway" || appId === "runner" ? appId : `app-${appId}`);

/** The private workspace that carries the Cloud product's version and changelog. */
export const productPackage = "@k2b/cloud-product";

export type ReleaseUnit = { name: string; dir: string; version: string; tagPrefix: string };

/**
 * Everything with its own version, changelog and Git tag: the Cloud product (`cloud-vX.Y.Z`) and each
 * published package (`npm-<directory>-vX.Y.Z`). Every other workspace ships as part of the product.
 */
export const releaseUnits = (root = workspaceRoot): ReleaseUnit[] =>
  workspacePackages(root).flatMap((dir) => {
    const {
      name = dir,
      version = "",
      private: isPrivate,
    } = JSON.parse(readFileSync(join(root, dir, "package.json"), "utf8")) as WorkspaceManifest;
    if (name === productPackage) return [{ name, dir, version, tagPrefix: "cloud-v" }];
    return isPrivate ? [] : [{ name, dir, version, tagPrefix: `npm-${basename(dir)}-v` }];
  });

export type ReleaseImage = { image: string; dockerfile: string; appId?: string };

/** Every image of one Cloud release: all applications plus the website and the Cloud Login PWA. */
export const releaseImages = (): ReleaseImage[] => [
  ...appIds().map((appId) => ({
    image: imageName(appId),
    dockerfile: appId === "runner" ? "packages/runner/Dockerfile" : "Dockerfile",
    appId,
  })),
  { image: "cloud-speedtest", dockerfile: "packages/speedtest/Dockerfile" },
  { image: "cloud-website", dockerfile: "docs-site/Dockerfile" },
  { image: "cloud-pwa-auth", dockerfile: "pwas/pwa-auth/Dockerfile" },
  { image: "cloud-notes", dockerfile: "pwas/notes/Dockerfile" },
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
