import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { type ApiOperation, extractOperations, parseOpenApiDocument } from "../../../packages/api-docs/src/openapi";

const metadata = z.object({
  info: z.object({ title: z.string(), description: z.string().default("") }),
  servers: z.array(z.object({ url: z.string().startsWith("/") })).nonempty(),
});

const apiHref = (id: string) => `/en/apps/${id}/api`;

export function readApi(id: string, value: unknown) {
  const document = parseOpenApiDocument(value);
  const { info, servers } = metadata.parse(document);
  const source = { id, name: id === "core" ? "Core" : info.title, description: info.description, url: servers[0].url };
  const operations = extractOperations(source, document);
  if (!operations.length) throw new Error(`Empty OpenAPI document for ${id}`);
  return { ...source, document, operations, href: apiHref(id), download: `/assets/generated/openapi/${id}.json` };
}

export type Api = ReturnType<typeof readApi>;
export type { ApiOperation };

// Method + path stays unique even when two routes have the same generated operationId.
export const keyFor = (op: ApiOperation) => `${op.method} ${op.path}`;
export const operationLink = (op: ApiOperation) => `${apiHref(op.app.id)}?${new URLSearchParams({ op: keyFor(op) })}`;

export function readCatalog() {
  const assets = process.env.NODE_ENV === "production" ? join(import.meta.dir, "assets") : join(import.meta.dir, "../../assets");
  const dir = join(assets, "generated/openapi");
  return readdirSync(dir)
    .filter((name) => name.endsWith(".json"))
    .map((name) => readApi(name.slice(0, -5), JSON.parse(readFileSync(join(dir, name), "utf8"))))
    .sort((a, b) => a.name.localeCompare(b.name, "en"));
}

export const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
export const entries = (value: unknown): [string, unknown][] => Object.entries(record(value) ? value : {});
export const text = (value: unknown) => (typeof value === "string" ? value : "");

// Resolve local JSON pointers only. Repeated references terminate at the named type.
export function resolveRef(document: unknown, value: unknown): Record<string, unknown> {
  if (!record(value)) return {};
  const ref = text(value.$ref);
  if (!ref.startsWith("#/")) return value;
  let target = document;
  for (const token of ref.slice(2).split("/")) {
    const key = token.replaceAll("~1", "/").replaceAll("~0", "~");
    if (!record(target) || !Object.hasOwn(target, key)) return value;
    target = target[key];
  }
  return record(target) ? target : value;
}
