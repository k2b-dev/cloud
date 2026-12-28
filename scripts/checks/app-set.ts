import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appIds, devServiceName, imageName, releasedAppIds, releaseImages } from "../workspace";
import { listFiles } from "./files";
import type { Finding, Rule } from "./rule";

const compareSets = (file: string, subject: string, expected: string[], actual: string[], findings: Finding[]) => {
  for (const id of expected) if (!actual.includes(id)) findings.push({ file, message: `${subject} is missing ${id}` });
  for (const id of actual)
    if (!expected.includes(id)) findings.push({ file, message: `${subject} declares ${id}, which is not a workspace application` });
};

type AppSet = {
  apps: string[];
  /** The applications of `apps` that a release contains. */
  released: string[];
  /** Applications with an image in the release. */
  images: string[];
  dev: { file: string; source: string };
  prod: { file: string; source: string };
};

/**
 * An application of the workspace runs in development. One that is not released yet stands nowhere an operator could
 * take it from: neither in the production Compose file nor among the images of a release.
 */
export const appSetFindings = ({ apps, released, images, dev, prod }: AppSet): Finding[] => {
  const findings: Finding[] = [];
  const devServices = [...dev.source.matchAll(/^ {2}(gateway|runner|app-[a-z0-9-]+):/gm)].map((match) => match[1]!);
  compareSets(dev.file, "compose.dev.yml", apps.map(devServiceName), devServices, findings);

  const prodImages = [...prod.source.matchAll(/image:\s*ghcr\.io\/k2b-dev\/(cloud-[a-z0-9-]+):/g)].map((match) => match[1]!);
  const unreleased = apps.filter((id) => !released.includes(id));
  for (const id of unreleased) {
    const next = `${id} is on the list unreleasedWorkspaces in scripts/workspace.ts and must not stand`;
    if (prodImages.includes(imageName(id)) || new RegExp(`^ {2}(?:${devServiceName(id)}|${id}-app-key):`, "m").test(prod.source))
      findings.push({ file: prod.file, message: `${next} in compose.prod.yml; run bun scripts/generate-app-deployments.ts` });
    if (images.includes(id)) findings.push({ file: "scripts/workspace.ts", message: `${next} among the images of a release` });
  }
  const known = prodImages.filter((image) => !unreleased.some((id) => imageName(id) === image));
  compareSets(prod.file, "compose.prod.yml", released.map(imageName), known, findings);
  for (const id of released)
    if (!images.includes(id)) findings.push({ file: "scripts/workspace.ts", message: `The images of a release are missing ${id}` });
  return findings;
};

/**
 * The IDs no other application may use as its package name. A reserved name stops an operator's own app, so an
 * application takes its name only with the release that contains it.
 */
export const renderReservations = (released: string[]): string => `${JSON.stringify(released.toSorted(), null, 2)}\n`;

/**
 * The application set has one source: `scripts/workspace.ts`. Compose files
 * must declare exactly that set, the production file without the applications
 * that are not released yet, and workflows must derive it instead of carrying
 * hand-written lists.
 */
export const rule: Rule = {
  name: "app-set",
  description: "compose.dev.yml services, compose.prod.yml images, and workflows agree with scripts/workspace.ts",
  run: async ({ workspaceRoot, fix }) => {
    const apps = appIds(workspaceRoot);
    const released = releasedAppIds(workspaceRoot);
    const findings: Finding[] = [];
    const reservationFile = join(workspaceRoot, "packages/cloud/src/_internal/built-in-app-ids.json");
    const reservations = renderReservations(released);
    let stored = "";
    try {
      stored = readFileSync(reservationFile, "utf8");
    } catch {}
    if (stored !== reservations) {
      if (fix) writeFileSync(reservationFile, reservations);
      else
        findings.push({
          file: reservationFile,
          message: "built-in app ID reservations differ from the released applications; run app-set --fix",
        });
    }

    const devFile = join(workspaceRoot, "apps/cloud/compose.dev.yml");
    const prodFile = join(workspaceRoot, "apps/cloud/deploy/compose.prod.yml");
    findings.push(
      ...appSetFindings({
        apps,
        released,
        images: releaseImages().flatMap(({ appId }) => appId ?? []),
        dev: { file: devFile, source: readFileSync(devFile, "utf8") },
        prod: { file: prodFile, source: readFileSync(prodFile, "utf8") },
      }),
    );

    const handWrittenList = /"accounts","api-docs"|accounts, api-docs|- accounts\n\s+- api-docs/;
    for (const file of listFiles(join(workspaceRoot, ".github", "workflows"), /\.ya?ml$/)) {
      const source = readFileSync(file, "utf8");
      const index = source.search(handWrittenList);
      if (index === -1) continue;
      findings.push({
        file,
        line: source.slice(0, index).split("\n").length,
        message: "hand-written application list; derive it from `bun scripts/workspace.ts apps` or `images`",
      });
    }

    return findings;
  },
};
