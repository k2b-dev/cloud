import { expect, test } from "bun:test";
import { resolveApplicationPackage } from "../../packages/cloud/src/_internal/application-package";
import { appIds, releasedAppIds, releaseImages, workspaceRoot } from "../workspace";
import { appSetFindings, renderReservations, rule } from "./app-set";

const compose = (ids: string[]) => ({
  dev: { file: "compose.dev.yml", source: `services:\n${ids.map((id) => `  app-${id}:\n    build: .\n`).join("")}` },
  prod: {
    file: "compose.prod.yml",
    source: `services:\n${ids.map((id) => `  app-${id}:\n    image: ghcr.io/k2b-dev/cloud-app-${id}:v1\n`).join("")}`,
  },
});
const messages = (input: { released: string[]; images: string[]; dev: string[]; prod: string[]; keys?: string }) => {
  const prod = compose(input.prod).prod;
  return appSetFindings({
    apps: ["inventory", "ledger"],
    released: input.released,
    images: input.images,
    dev: compose(input.dev).dev,
    prod: { ...prod, source: `${prod.source}\nsecrets:\n${input.keys ?? ""}` },
  }).map(({ message }) => message);
};

test("an application that is not released yet runs in development and nowhere else", () => {
  const released = ["inventory"];
  const good = { released, images: released, dev: ["inventory", "ledger"], prod: released };
  expect(messages(good)).toEqual([]);
  expect(messages({ ...good, dev: released })).toEqual(["compose.dev.yml is missing app-ledger"]);
  const next = "ledger is on the list unreleasedWorkspaces in scripts/workspace.ts and must not stand";
  const inProduction = `${next} in compose.prod.yml; run bun scripts/generate-app-deployments.ts`;
  expect(messages({ ...good, prod: ["inventory", "ledger"] })).toEqual([inProduction]);
  expect(messages({ ...good, keys: "  ledger-app-key:\n    file: ./secrets/ledger.key\n" })).toEqual([inProduction]);
  expect(messages({ ...good, images: ["inventory", "ledger"] })).toEqual([`${next} among the images of a release`]);
});

test("an application that left the list must be in production and among the images", () => {
  const both = ["inventory", "ledger"];
  const good = { released: both, images: both, dev: both, prod: both };
  expect(messages(good)).toEqual([]);
  expect(messages({ ...good, prod: ["inventory"] })).toEqual(["compose.prod.yml is missing cloud-app-ledger"]);
  expect(messages({ ...good, images: ["inventory"] })).toEqual(["The images of a release are missing ledger"]);
  expect(messages({ ...good, prod: [...both, "unknown"] })).toEqual([
    "compose.prod.yml declares cloud-app-unknown, which is not a workspace application",
  ]);
});

test("an application reserves its name with its release, and stops no app of an operator before", () => {
  const released = releasedAppIds();
  for (const id of appIds()) {
    const start = () => resolveApplicationPackage("reports", id);
    if (released.includes(id)) expect(start).toThrow("is reserved for its built-in application");
    else expect(start()).toBe(id);
  }
  // Leaving the list of unreleased workspaces is all it takes.
  expect(JSON.parse(renderReservations(appIds()))).toEqual(appIds().toSorted());
});

test("the repository holds the rule, and a release has exactly the released applications", async () => {
  expect(await rule.run({ workspaceRoot, fix: false, flags: new Set() })).toEqual([]);
  expect(releaseImages().flatMap(({ appId }) => appId ?? [])).toEqual(releasedAppIds());
});
