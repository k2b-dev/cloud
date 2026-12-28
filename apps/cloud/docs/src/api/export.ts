import { join } from "node:path";
import { Hono } from "hono";
import { z } from "zod";
import { httpAppIds, packageDir, releasedAppIds, workspaceRoot } from "../../../../../scripts/workspace";

// Each application owns its config, process identity and path aliases. Import its router in isolation,
// without reading a deployment's environment, invoking start(), or dispatching a request.
async function exportApp(id: string) {
  const src = join(workspaceRoot, packageDir(id), "src");
  const config = await import(join(src, "config.ts"));
  const meta = z.object({ name: z.string(), description: z.string().optional(), openapi: z.string().optional() }).parse(config.app.meta);
  if (!meta.openapi) return;

  const api = await import(join(src, "api/index.ts"));
  const router: unknown = id === "tools" ? api.createToolsApiRouter() : (api.openApiRoutes ?? api.default);
  if (!(router instanceof Hono)) throw new Error(`Missing HTTP router for ${id}`);
  const { openApiDocument } = await import(join(workspaceRoot, "packages/cloud/src/_internal/openapi.ts"));
  const spec = await openApiDocument(router, meta, meta.openapi);
  await Bun.write(join(import.meta.dir, "../../assets/generated/openapi", `${id}.json`), JSON.stringify(spec));
}

// The public website describes only what somebody can install.
export const applications = httpAppIds().filter((id) => id !== "gateway" && releasedAppIds().includes(id));
if (import.meta.main) {
  const id = Bun.argv[2];
  if (!applications.includes(id)) throw new Error("Expected an HTTP application ID.");
  await exportApp(id);
}

export async function exportApis() {
  // Bound memory use when several application trees contain the full platform.
  for (let offset = 0; offset < applications.length; offset += 3) {
    const group = applications.slice(offset, offset + 3);
    const jobs = group.map((id) =>
      Bun.spawn([process.execPath, "--no-env-file", import.meta.path, id], {
        env: { NODE_ENV: "production" },
        stdout: "inherit",
        stderr: "inherit",
      }),
    );
    const codes = await Promise.all(jobs.map((job) => job.exited));
    const failed = group.filter((_, index) => codes[index] !== 0);
    if (failed.length) throw new Error(`OpenAPI export failed for ${failed.join(", ")}`);
  }
}
