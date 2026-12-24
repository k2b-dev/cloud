import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { productPackage, releaseUnits, workspaceRoot } from "./workspace";

const step = z.object({
  id: z.string().optional(),
  uses: z.string().optional(),
  if: z.string().optional(),
  with: z.record(z.string(), z.unknown()).optional(),
  run: z.string().optional(),
  "working-directory": z.string().optional(),
});
const workflow = z.object({
  jobs: z.record(
    z.string(),
    z.object({
      if: z.string().optional(),
      needs: z.union([z.string(), z.array(z.string())]).optional(),
      environment: z.union([z.string(), z.object({ name: z.string(), deployment: z.boolean().optional() })]).optional(),
      permissions: z.record(z.string(), z.string()).optional(),
      steps: z.array(step).optional(),
    }),
  ),
});
const read = (name: string) => readFileSync(join(workspaceRoot, ".github/workflows", name), "utf8");
const manifest = z.object({ dependencies: z.record(z.string(), z.string()).default({}) });
const dependencies = (dir: string) =>
  Object.keys(manifest.parse(JSON.parse(readFileSync(join(workspaceRoot, dir, "package.json"), "utf8"))).dependencies);

const units = releaseUnits();
const packages = units.filter((unit) => unit.name !== productPackage);

test("only the release plan requests the app token and uses it to write the release pull request", () => {
  const text = read("main.yml");
  const { jobs } = workflow.parse(Bun.YAML.parse(text));
  const plan = jobs["release-plan"]!;
  // The app checks this OIDC claim, so the environment keeps the name it was registered with.
  expect(plan.environment).toEqual({ name: "release-please", deployment: false });
  expect(plan.permissions?.["id-token"]).toBe("write");
  for (const [name, job] of Object.entries(jobs)) if (name !== "release-plan") expect(job.environment).toBeUndefined();
  const token = plan.steps?.find((item) => item.uses?.startsWith("actions/create-github-app-token@"));
  expect(token?.if).toBe("github.event_name == 'push' && vars.RELEASE_PLEASE_APP_CLIENT_ID != ''");
  // Omitting owner and repositories scopes the token to this repository.
  expect(token?.with).toEqual({
    "client-id": "${{ vars.RELEASE_PLEASE_APP_CLIENT_ID }}",
    "permission-contents": "write",
    "permission-issues": "write",
    "permission-pull-requests": "write",
  });
  const use = `steps.${token?.id}.outputs.token`;
  const credential = plan.steps?.find((item) => item.uses?.startsWith("changesets/action/version@"))?.with?.["github-token"];
  expect(credential).toEqual(expect.stringContaining(`\${{ ${use} ||`));
  expect(text.split(use)).toHaveLength(2);
});

test("Cloud ships every published package, so each of their releases also releases Cloud", () => {
  const product = units.find((unit) => unit.name === productPackage)!;
  expect(dependencies(product.dir).toSorted()).toEqual(packages.map((unit) => unit.name).toSorted());
});

test("a release resumed from before the folders moved builds the CLI from its old folder", () => {
  const { jobs } = workflow.parse(Bun.YAML.parse(read("release.yml")));
  const output = "needs.verify-tag.outputs.cli";
  for (const [name, { needs = [], steps = [] }] of Object.entries(jobs)) {
    // Each job checks out the commit of the release, so only the step that looks at that tree may name a folder.
    const text = JSON.stringify(steps.filter((item) => item.id !== "tag"));
    expect(text).not.toMatch(/apps\/cloud\/cli|packages\/cloud-cli/);
    if (text.includes(output)) expect({ name, needs: [needs].flat() }).toEqual({ name, needs: expect.arrayContaining(["verify-tag"]) });
  }
  const script = jobs["verify-tag"]!.steps!.find((item) => item.id === "tag")!.run!;
  const find = script.slice(script.indexOf("cli="), script.indexOf("\n", script.indexOf("|| cli=")));
  const folder = (cwd: string) =>
    Bun.spawnSync(["bash", "-c", `${find}\necho "$cli"`], { cwd })
      .stdout.toString()
      .trim();
  expect(folder(workspaceRoot)).toBe("apps/cloud/cli");
  expect(folder(tmpdir())).toBe("packages/cloud-cli");
});

test("release.yml publishes every package from its archive, after the packages it pins", () => {
  const { jobs } = workflow.parse(Bun.YAML.parse(read("release.yml")));
  const job = (tagPrefix: string) => tagPrefix.replace(/-v$/, "");
  expect(
    Object.keys(jobs)
      .filter((id) => id.startsWith("npm-"))
      .toSorted(),
  ).toEqual(packages.map((unit) => job(unit.tagPrefix)).toSorted());
  for (const { name, dir, tagPrefix } of packages) {
    const { if: condition, needs = [], steps = [] } = jobs[job(tagPrefix)]!;
    expect(condition).toContain(`contains(fromJSON(inputs.released), '${name}')`);
    const pinned = packages.filter((unit) => dependencies(dir).includes(unit.name)).map((unit) => job(unit.tagPrefix));
    expect([needs].flat()).toEqual(expect.arrayContaining(pinned));
    const publish = steps.at(-1)!;
    expect(publish["working-directory"]).toBe(dir);
    expect(publish.run).toContain(`"${name}@$version"`);
    // `bun publish` writes no provenance, and `npm pack` would keep a workspace specifier.
    expect(publish.run).toMatch(/bun pm pack[\s\S]+npm publish "\$\{archive\[0\]\}" --provenance --access public --tag "\$NPM_TAG"/);
  }
});
