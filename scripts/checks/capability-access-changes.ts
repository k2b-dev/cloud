import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { compileCapabilities } from "../../packages/cloud/src/_internal/capabilities";
import { type CapabilityManifest, capabilityActionPolicy } from "../../packages/cloud/src/contracts/capabilities";
import { exampleApp } from "../../tests/fixtures/example-app/definition";
import { packageIds } from "../workspace";
import { ACTIONS, type AccessEntry } from "./capability-access-changes/actions";
import { loadDeclaration } from "./capability-presentation";
import type { Finding, Rule } from "./rule";

const LIST = "scripts/checks/capability-access-changes/actions.ts";
const CASES = "tests/integration/access-changing-actions.integration.test.ts";
const GUIDE = "/en/docs/platform/capabilities#say-when-an-action-changes-access";
const EXAMPLE = "tests/fixtures/example-app/definition.ts";

/** The only actions that may still be open in the list. Take one out as soon as its application says it. Never add one. */
export const MAY_BE_OPEN: ReadonlySet<string> = new Set([
  "core.code.version.reject",
  "core.code.version.request_changes",
  "filesv2.content.create",
  "filesv2.entry.copy",
  "filesv2.entry.move",
  "filesv2.entry.rename",
  "filesv2.file.save.v1",
  "filesv2.folder.create",
  "filesv2.provider.save",
  "filesv2.trash.restore",
  "mail.conversation.assign",
  "mail.conversation.assign.batch",
]);

export type AppActions = { appId: string; file: string; manifest: CapabilityManifest };

/** The actions that the table of cases names, each as `action: "<app>.<action>"`. */
export const testedActions = (source: string): Set<string> =>
  new Set([...source.matchAll(/\baction: "([^"]+)"/g)].flatMap(([, id]) => id ?? []));

export const accessChangeFindings = ({
  apps,
  list,
  mayBeOpen,
  tested,
}: {
  apps: readonly AppActions[];
  list: Readonly<Record<string, AccessEntry>>;
  mayBeOpen: ReadonlySet<string>;
  tested: ReadonlySet<string>;
}): Finding[] => {
  const findings: Finding[] = [];
  const known = new Set<string>();
  for (const { appId, file, manifest } of apps)
    for (const action of manifest.actions) {
      const id = `${appId}.${action.localId}`;
      known.add(id);
      const entry = Object.hasOwn(list, id) ? list[id] : undefined;
      if (!entry) {
        findings.push({
          file,
          message: `${id} is not in ${LIST}. Add it with always, sometimes or never and one sentence why. Does a person, a group, a service account or a visitor see or change something afterwards and could not before, or the other way round? See ${GUIDE}`,
        });
        continue;
      }
      if (entry.open !== undefined) {
        if (!mayBeOpen.has(id))
          findings.push({
            file,
            message: `${id} cannot be open. The open actions only become fewer, so let the application say it. See ${GUIDE}`,
          });
        continue;
      }
      const policy = capabilityActionPolicy(manifest, action.localId);
      const asks = policy !== undefined && "ask" in policy ? policy.ask : undefined;
      if (entry.answer === "always" && asks !== "changes_access")
        findings.push({
          file,
          message: `${id} always changes access. Give it policy: { ask: "changes_access" }, so that an agent always asks. See ${GUIDE}`,
        });
      if (entry.answer === "sometimes" && !(policy && action.review))
        findings.push({
          file,
          message: `${id} sometimes changes access. Give it a policy and a review() that names ask: "changes_access" first when the readers differ. See ${GUIDE}`,
        });
      if (entry.answer === "never" && asks === "changes_access")
        findings.push({
          file,
          message: `${id} never changes access by the list, but its policy says { ask: "changes_access" }. Correct the one that is wrong. See ${GUIDE}`,
        });
      if (entry.answer !== "never" && !tested.has(id))
        findings.push({
          file: CASES,
          message: `${id} has no case. Add one with a call that changes access${entry.answer === "sometimes" ? " and one with a call that does not" : ""}. Only this test sees whether the review() names the reason.`,
        });
    }
  for (const id of Object.keys(list))
    if (!known.has(id)) findings.push({ file: LIST, message: `${id} does not exist. Remove it, or correct its name.` });
  for (const id of mayBeOpen)
    if (list[id]?.open === undefined)
      findings.push({
        file: "scripts/checks/capability-access-changes.ts",
        message: `${id} is no longer open. Take it out of MAY_BE_OPEN.`,
      });
  return findings;
};

export const rule: Rule = {
  name: "capability-access-changes",
  description: "Know for every action of every app whether it changes access, and let the app say so to Cloud",
  run: async ({ workspaceRoot }) => {
    const apps: AppActions[] = [];
    const findings: Finding[] = [];
    for (const appId of packageIds(workspaceRoot)) {
      const loaded = await loadDeclaration(workspaceRoot, appId);
      if (!loaded) continue;
      if ("message" in loaded) findings.push(loaded);
      else apps.push({ appId, file: loaded.file, manifest: loaded.compiled.manifest });
    }
    const example = exampleApp("full", { id: "example-app" });
    apps.push({
      appId: example.id,
      file: join(workspaceRoot, EXAMPLE),
      manifest: compileCapabilities(example.id, example.capabilities).manifest,
    });
    const cases = join(workspaceRoot, CASES);
    const tested = testedActions(existsSync(cases) ? readFileSync(cases, "utf8") : "");
    const inRoot = (finding: Finding): Finding =>
      finding.file?.startsWith("/") || !finding.file ? finding : { ...finding, file: join(workspaceRoot, finding.file) };
    return [...findings, ...accessChangeFindings({ apps, list: ACTIONS, mayBeOpen: MAY_BE_OPEN, tested }).map(inRoot)];
  },
};
