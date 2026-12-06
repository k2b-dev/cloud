import { expect, test } from "bun:test";
import { ok } from "@k2b/stdlib";
import { z } from "zod";
import { compileCapabilities } from "../_internal/capabilities";
import { defineCapabilities } from "../contracts/capabilities";
import type { CapabilityRegistryEntry } from "../contracts/registry";
import { CloudAiPresentInputSchema, CloudAiPresentOutputSchema, createCloudAiPresentTool } from "./file-tools";
import { readAiResourcePresentations } from "./present-resources";
import { recentTestAuthority } from "./recent-resources.test-fixture";
import type { AiResourceReaderDependencies } from "./resource-readers";
import { prepareAiTools } from "./tools";

const app = (appId: string): CapabilityRegistryEntry => ({
  appId,
  appName: appId,
  appIcon: "ti ti-note",
  appDescription: "Test provider",
  endpoint: `/api/${appId}/capabilities`,
  manifest: compileCapabilities(
    appId,
    defineCapabilities({
      protocolVersion: 2,
      types: { item: { title: "Item", description: "A provider resource.", reader: "item.read" } },
      queries: {
        "item.read": {
          title: "Read item",
          description: "Read a resource.",
          input: z.object({ id: z.string().describe("Resource ID.") }).strict(),
          data: z.unknown(),
          openWorld: false,
          run: async () => ok({ data: {} }),
        },
      },
      actions: {},
    }),
  ).manifest,
});

const apps = [app("sketches"), app("proposals")];
const dependencies: AiResourceReaderDependencies = {
  listRegistry: async () => apps,
  listApps: async () =>
    apps.map((app) => ({
      id: app.appId,
      name: app.appName,
      icon: app.appIcon,
      description: app.appDescription,
      routes: [`/app/${app.appId}`],
      baseUrl: "http://test.invalid",
    })),
  dispatch: async (params) => {
    expect(params.authority).toBe(recentTestAuthority);
    expect(params.locale).toBe("de");
    const { id } = z.object({ id: z.string() }).parse(params.input);
    if (id === "forbidden") return Response.json({ error: "private provider detail" }, { status: 403 });
    return Response.json({
      data: { privateProviderDto: "never returned" },
      refs: [{ type: `${params.appId}.item`, id, title: `${params.appId} current title`, preview: "Provider summary", revision: "2" }],
      links: [
        { rel: "open", href: `/app/${params.appId}/items/${id}` },
        { rel: "frame", href: `/app/${params.appId}/items/${id}/panel` },
      ],
    });
  },
};

test("present roundtrips two unrelated providers with current authority, provider summary, revision and route", async () => {
  const tool = createCloudAiPresentTool(dependencies);
  // Exercise the runtime adapter too: it must carry the verified authority into the tool.
  const runtime = prepareAiTools({
    tools: [tool],
    actor: recentTestAuthority.actor,
    authority: recentTestAuthority,
    conversationId: "chat",
    locale: "de",
  }).tools[0]!;
  if (runtime.kind !== "server") throw new Error("Expected server tool");
  for (const appId of ["sketches", "proposals"]) {
    const result = await runtime.execute(
      { ref: { type: `${appId}.item`, id: "one", revision: "2", title: "Invented model title" } },
      {
        signal: new AbortController().signal,
        requestApproval: async () => true,
        requestClientTool: async () => {
          throw new Error("Unexpected client call");
        },
      },
    );
    expect(CloudAiPresentOutputSchema.parse(JSON.parse(JSON.stringify(result)))).toEqual({
      resource: {
        type: `${appId}.item`,
        id: "one",
        revision: "2",
        title: `${appId} current title`,
        preview: "Provider summary",
        href: `/app/${appId}/items/one`,
        frameHref: `/app/${appId}/items/one/panel`,
      },
    });
    expect(JSON.stringify(result)).not.toContain("privateProviderDto");
    expect(JSON.stringify(result)).not.toContain("Invented model title");
  }
});

test("forbidden and stale references fail closed; no supplied title or route is a fallback", async () => {
  const resources = await readAiResourcePresentations({
    refs: [
      { type: "sketches.item", id: "forbidden", title: "Secret cached title" },
      { type: "proposals.item", id: "one", revision: "1" },
    ],
    authority: recentTestAuthority,
    locale: "de",
    signal: new AbortController().signal,
    dependencies,
  });
  expect(resources.size).toBe(0);
  const tool = createCloudAiPresentTool(dependencies);
  if (tool.location !== "server") throw new Error("Expected server tool");
  await expect(
    tool.run(
      { ref: { type: "sketches.item", id: "one" } },
      {
        actor: recentTestAuthority.actor,
        conversationId: "chat",
        signal: new AbortController().signal,
        requestApproval: async () => true,
        requestClientTool: async () => {
          throw new Error("Unexpected client call");
        },
      },
    ),
  ).rejects.toThrow("Resource not available");
});

test("present selects exactly one real resource or conversation file", () => {
  expect(CloudAiPresentInputSchema.safeParse({}).success).toBe(false);
  expect(CloudAiPresentInputSchema.safeParse({ path: "/draft.eml", ref: { type: "sketches.item", id: "one" } }).success).toBe(false);
  expect(CloudAiPresentInputSchema.safeParse({ path: "/draft.eml" }).success).toBe(true);
});
