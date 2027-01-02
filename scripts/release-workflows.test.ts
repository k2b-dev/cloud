import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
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
  on: z.object({ workflow_call: z.object({ inputs: z.record(z.string(), z.unknown()) }).optional() }).loose(),
  jobs: z.record(
    z.string(),
    z.object({
      if: z.string().optional(),
      uses: z.string().optional(),
      with: z.record(z.string(), z.unknown()).optional(),
      needs: z.union([z.string(), z.array(z.string())]).optional(),
      environment: z.union([z.string(), z.object({ name: z.string(), deployment: z.boolean().optional() })]).optional(),
      permissions: z.record(z.string(), z.string()).optional(),
      steps: z.array(step).optional(),
    }),
  ),
});
const read = (name: string) => readFileSync(join(workspaceRoot, ".github/workflows", name), "utf8");
const parse = (name: string) => workflow.parse(Bun.YAML.parse(read(name)));
const specs = z.record(z.string(), z.string()).default({});
const manifest = z.object({ dependencies: specs, peerDependencies: specs });
const manifestOf = (dir: string) => manifest.parse(JSON.parse(readFileSync(join(workspaceRoot, dir, "package.json"), "utf8")));

const units = releaseUnits();
const packages = units.filter((unit) => unit.name !== productPackage);
const jobOf = (unit: { tagPrefix: string }) => unit.tagPrefix.replace(/-v$/, "");

test("only the release-pr job requests the app token and uses it to write the release pull request", () => {
  const text = read("main.yml");
  const { jobs } = parse("main.yml");
  const plan = jobs["release-pr"]!;
  // The app checks this OIDC claim, so the environment keeps the name it was registered with.
  expect(plan.environment).toEqual({ name: "release-please", deployment: false });
  expect(plan.permissions?.["id-token"]).toBe("write");
  for (const [name, job] of Object.entries(jobs)) if (name !== "release-pr") expect(job.environment).toBeUndefined();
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

test("only a run on main starts other runs or writes the release pull request", () => {
  const { jobs } = parse("main.yml");
  const starters = Object.entries(jobs).filter(([, { permissions }]) => permissions?.actions === "write");
  expect(starters.map(([name]) => name)).toEqual(["resume"]);
  expect(jobs.resume!.if).toBe("github.ref == 'refs/heads/main'");
  expect(jobs["release-pr"]!.if).toStartWith("github.ref == 'refs/heads/main' && ");
  // The commit of a version is in the history.
  for (const name of ["resume", "release-plan", "release-pr"])
    expect(jobs[name]!.steps?.find((item) => item.uses?.startsWith("actions/checkout@"))?.with?.["fetch-depth"]).toBe(0);
});

test("a run publishes its own commit with the release workflow of main", () => {
  const { release, images } = parse("main.yml").jobs;
  // Installed cld versions only accept a signature by release.yml@refs/heads/main, also for a run on a tag.
  expect(release!.uses).toBe("k2b-dev/cloud/.github/workflows/release.yml@main");
  // npm and GitHub name github.sha as the source, whatever else the run would check out.
  expect(release!.with?.sha).toBe("${{ github.sha }}");
  // actionlint does not read a workflow with a repository in its name.
  expect(Object.keys(release!.with ?? {}).toSorted()).toEqual(Object.keys(parse("release.yml").on.workflow_call!.inputs).toSorted());
  expect(images!.with?.release).toBe("sha-${{ needs.release-plan.outputs.sha12 }}");
});

test("a release from before the folders moved builds the CLI from its old folder", () => {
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

test("Cloud ships every published package, so each of their releases also releases Cloud", () => {
  const product = units.find((unit) => unit.name === productPackage)!;
  expect(Object.keys(manifestOf(product.dir).dependencies).toSorted()).toEqual(packages.map((unit) => unit.name).toSorted());
});

/** The published packages that must be on npm before this one, through dependencies and peers. */
const before = (dir: string): typeof packages => {
  const { dependencies, peerDependencies } = manifestOf(dir);
  const direct = packages.filter(({ name }) => name in dependencies || name in peerDependencies);
  return [...new Set(direct.flatMap((unit) => [unit, ...before(unit.dir)]))];
};

test("release.yml publishes every package after everything it needs, also its peers", () => {
  const { jobs } = parse("release.yml");
  const npmJobs = Object.keys(jobs).filter((id) => id.startsWith("npm-"));
  expect(npmJobs.toSorted()).toEqual(packages.map(jobOf).toSorted());
  expect(before("packages/ui").map(jobOf)).toContain("npm-ssr");
  for (const unit of packages) {
    const { if: condition = "", needs = [], steps = [] } = jobs[jobOf(unit)]!;
    expect(condition).toContain(`contains(fromJSON(inputs.released), '${unit.name}')`);
    const earlier = before(unit.dir).map(jobOf);
    expect([needs].flat()).toEqual(expect.arrayContaining(earlier));
    // A failed job skips the jobs that need it, so each one checks everything before it.
    for (const id of earlier) expect(condition).toContain(`(needs.${id}.result == 'success' || needs.${id}.result == 'skipped')`);
    expect(steps.at(-1)!.run).toBe(`.github/npm-publish.sh ${unit.dir}`);
  }
});

test("release.json comes after everything else, because it says that the release is complete", () => {
  const text = read("release.yml");
  const { complete, publish } = parse("release.yml").jobs;
  expect([complete!.needs].flat().toSorted()).toEqual(["publish", ...packages.map(jobOf)].toSorted());
  expect(complete!.if).toContain("needs.publish.result == 'success'");
  for (const result of ["failure", "cancelled"]) expect(complete!.if).toContain(`!contains(needs.*.result, '${result}')`);
  expect(complete!.steps?.at(-1)?.run).toBe('gh release upload "cloud-v$VERSION" --clobber release/release.json');
  expect(JSON.stringify(publish!.steps)).not.toContain("release.json");
  expect(text.match(/> release\.json/g)).toHaveLength(1);
});

test("no workflow stores a build cache in the Actions cache of GitHub", () => {
  // Nobody on main writes such a cache, so only a later commit of one pull request could read it. Its uploads cost more than the
  // builds, and one that hangs takes the job past its limit: ignore-error forgives a failed upload, not a slow one.
  const dir = join(workspaceRoot, ".github/workflows");
  for (const name of readdirSync(dir)) expect({ name, uses: read(name).includes("type=gha") }).toEqual({ name, uses: false });
});
