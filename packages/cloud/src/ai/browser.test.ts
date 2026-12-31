import { afterEach, describe, expect, test } from "bun:test";
import { launchAssistant } from "./browser";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("launchAssistant", () => {
  test("creates a structured draft and returns the Assistant deep link", async () => {
    const calls: Array<[RequestInfo | URL, RequestInit | undefined]> = [];
    globalThis.fetch = Object.assign(
      async (request: RequestInfo | URL, init?: RequestInit) => {
        calls.push([request, init]);
        return Response.json({ id: "cHt234", shortId: "cHt234" }, { status: 201 });
      },
      { preconnect: originalFetch.preconnect },
    );

    const input = {
      skills: ["cloud-mail"],
      launchedByAppId: "mail",
      draft: {
        content: [
          {
            type: "resource" as const,
            ref: { type: "mail.draft", id: "Draft1" },
            title: "Quarterly update",
            icon: "ti ti-mail",
            href: "/app/mail/drafts/Draft1",
          },
        ],
      },
      preloadTools: [{ appId: "mail", kind: "query" as const, id: "draft.read" }, { name: "text_editor" }],
    };
    const launch = await launchAssistant(input);

    expect(launch.href).toBe("/app/assistant?conversation=cHt234");
    expect(calls).toEqual([
      [
        "/api/ai/conversations",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(input),
        },
      ],
    ]);
  });

  test("uploads browser files into the draft before the draft names them", async () => {
    const skill = { type: "resource", ref: { type: "core.ai.skill", id: "Sk2345" }, title: "cloud-grids", icon: "ti ti-sparkles" };
    const calls: Array<[string, RequestInit | undefined]> = [];
    let file: { type: "upload"; id: string; name: string; mediaType: string; size: number } | undefined;
    globalThis.fetch = Object.assign(
      async (request: RequestInfo | URL, init?: RequestInit) => {
        const path = String(request);
        calls.push([path, init]);
        if (path === "/api/ai/conversations") {
          return Response.json({ id: "cHt234", shortId: "cHt234" }, { status: 201 });
        }
        const id = /\/draft\/files\/([0-9a-f-]{36})$/.exec(path)?.[1];
        if (id) {
          file = { type: "upload", id, name: "brief.txt", mediaType: "text/plain", size: 5 };
          return Response.json({ file });
        }
        if (init?.method !== "PUT") return Response.json({ content: [skill], revision: 1, updatedAt: "2026-08-18T00:00:00.000Z" });
        return Response.json({
          content: [file],
          revision: 2,
          updatedAt: "2026-08-18T00:00:00.000Z",
        });
      },
      { preconnect: originalFetch.preconnect },
    );

    const launch = await launchAssistant({ skills: ["cloud-grids"], files: [new File(["brief"], "brief.txt", { type: "text/plain" })] });

    expect(launch.conversation.shortId).toBe("cHt234");
    expect(calls.map(([path, init]) => `${init?.method ?? "GET"} ${path}`)).toEqual([
      "POST /api/ai/conversations",
      `PUT /api/ai/conversations/cHt234/draft/files/${file!.id}`,
      "GET /api/ai/conversations/cHt234/draft",
      "PUT /api/ai/conversations/cHt234/draft",
    ]);
    expect(JSON.parse(String(calls[3]![1]?.body))).toEqual({
      expectedRevision: 1,
      content: [skill, file],
    });
  });
});
