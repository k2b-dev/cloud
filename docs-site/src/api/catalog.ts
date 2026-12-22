import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { parseOpenApiDocument } from "../../../packages/api-docs/src/openapi";

const metadata = z.object({
  info: z.object({ title: z.string(), description: z.string().default("") }),
  servers: z.array(z.object({ url: z.string().startsWith("/") })).nonempty(),
});

function readApi(id: string, value: unknown) {
  const document = parseOpenApiDocument(value);
  const { info, servers } = metadata.parse(document);
  return {
    id,
    name: id === "core" ? "Core" : info.title,
    description: info.description,
    url: servers[0].url,
    document,
    path: `/${id}/api`,
    download: `/assets/generated/openapi/${id}.json`,
  };
}

export function readCatalog() {
  const assets = process.env.NODE_ENV === "production" ? join(import.meta.dir, "assets") : join(import.meta.dir, "../../assets");
  const dir = join(assets, "generated/openapi");
  return readdirSync(dir)
    .filter((name) => name.endsWith(".json"))
    .map((name) => readApi(name.slice(0, -5), JSON.parse(readFileSync(join(dir, name), "utf8"))))
    .sort((a, b) => a.name.localeCompare(b.name, "en"));
}
