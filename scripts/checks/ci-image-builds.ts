import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { releaseImages } from "../workspace";
import type { Finding, Rule } from "./rule";

const workflowSchema = z.object({
  jobs: z.record(
    z.string(),
    z.object({
      steps: z
        .array(
          z.object({
            uses: z.string().optional(),
            run: z.string().optional(),
            with: z
              .object({ file: z.string().optional(), "cache-to": z.string().optional(), "build-args": z.string().optional() })
              .loose()
              .optional(),
          }),
        )
        .default([]),
    }),
  ),
});

/** Dockerfiles that a docker/build-push-action step of the workflow builds. */
const builtDockerfiles = (workflow: z.infer<typeof workflowSchema>): Set<string> =>
  new Set(
    Object.values(workflow.jobs)
      .flatMap((job) => job.steps)
      .filter((step) => step.uses?.startsWith("docker/build-push-action@"))
      .map((step) => step.with?.file ?? "Dockerfile"),
  );

/**
 * main.yml builds every release image. Each Dockerfile has its own narrow COPY
 * set and build-time checks, so the PR gate builds each one too; otherwise a
 * file missing from that set first fails on main (07.11.2026, cloud-website).
 * Cache exports only speed up future builds; their failure must not fail one.
 * A build command without --file takes the Dockerfile of the top folder, which
 * no search for a moved path finds, so each command must reach a Dockerfile.
 */
export const rule: Rule = {
  name: "ci-image-builds",
  description: "the PR gate builds every release image Dockerfile and workflow cache exports tolerate failure",
  run: async ({ workspaceRoot }) => {
    const findings: Finding[] = [];
    for (const path of new Bun.Glob(".github/workflows/*.{yml,yaml}").scanSync(workspaceRoot)) {
      const file = join(workspaceRoot, path);
      const parsed = workflowSchema.safeParse(Bun.YAML.parse(readFileSync(file, "utf8")));
      if (!parsed.success) {
        findings.push({ file, message: `unexpected workflow shape:\n${z.prettifyError(parsed.error)}` });
        continue;
      }
      if (path === ".github/workflows/ci.yml") {
        const built = builtDockerfiles(parsed.data);
        const required = [...new Set(releaseImages().map((image) => image.dockerfile))];
        findings.push(
          ...required
            .filter((dockerfile) => !built.has(dockerfile))
            .map((dockerfile) => ({
              file,
              message: `${dockerfile} builds a release image but no ci.yml job builds it; add a docker/build-push-action step`,
            })),
        );
      }
      for (const [job, { steps }] of Object.entries(parsed.data.jobs)) {
        for (const step of steps) {
          const limits = (step.with?.["build-args"] ?? "")
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter((line) => line.startsWith("INSTALL_LIMIT_SECONDS="));
          if (step.uses?.startsWith("docker/build-push-action@") && (limits.length !== 1 || limits[0] !== "INSTALL_LIMIT_SECONDS=120")) {
            findings.push({
              file,
              message: `${job}: image builds must explicitly pass INSTALL_LIMIT_SECONDS=120; local image builds remain unbounded`,
            });
          }
          // Literal docker build commands in run steps (including continued lines).
          const commands = (step.run ?? "").replace(/\\\r?\n/g, " ");
          for (const build of commands.matchAll(/(?:^|[\n;&|])[ \t]*docker[ \t]+(?:build|buildx[ \t]+build)\b([^\n;&|]*)/g)) {
            const options = build[1] ?? "";
            const named = /(?:^|[ \t])(?:--file|-f)(?:=|[ \t]+)["']?([^ \t"']+)/.exec(options)?.[1];
            // Without a name, Docker reads the Dockerfile of the build context, which is the last argument.
            const context = options
              .trim()
              .split(/[ \t]+/)
              .findLast((word) => existsSync(join(workspaceRoot, word)));
            const dockerfile = named ?? join(context ?? ".", "Dockerfile");
            // The rule does not know the value of a variable, and `-` reads the Dockerfile from the input.
            if (!/^-$|\$/.test(dockerfile) && !existsSync(join(workspaceRoot, dockerfile))) {
              findings.push({ file, message: `${job}: docker build reads ${dockerfile}, which does not exist; name one with --file` });
            }
            const args = [...options.matchAll(/--build-arg(?:=|[ \t]+)(?:"([^"]*)"|'([^']*)'|([^ \t]+))/g)]
              .map((arg) => arg[1] ?? arg[2] ?? arg[3] ?? "")
              .filter((arg) => arg.startsWith("INSTALL_LIMIT_SECONDS="));
            if (args.length !== 1 || args[0] !== "INSTALL_LIMIT_SECONDS=120") {
              findings.push({
                file,
                message: `${job}: docker build must explicitly pass --build-arg INSTALL_LIMIT_SECONDS=120; local image builds remain unbounded`,
              });
            }
          }
          const cacheExports = (step.with?.["cache-to"] ?? "")
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter(Boolean);
          if (cacheExports.some((value) => !/(?:^|,)\s*ignore-error=true(?=,|\s|['"]|$)/.test(value))) {
            findings.push({
              file,
              message: `${job}: every cache-to export must set ignore-error=true so a cache failure cannot fail the image build`,
            });
          }
        }
      }
    }
    return findings;
  },
};
