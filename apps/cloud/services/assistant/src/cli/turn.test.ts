import { expect, test } from "bun:test";
import { link, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CloudCliContext } from "@k2b/cloud/cli";
import { reviewLocalFile } from "./local-file";
import { queuedNotice, submitAssistantTurn, uploadAttachment, validateLocalAttachments } from "./turn";

test("a terminal attachment sends only the file checked when it was attached", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cld-upload-test-"));
  const previous = process.env.CLD_CONFIG;
  try {
    const path = join(directory, "notes.txt");
    const config = join(directory, "cld.json");
    process.env.CLD_CONFIG = config;
    await writeFile(path, "attached");
    await writeFile(config, "FAKE-CLOUD-TOKEN");
    const review = await reviewLocalFile(path);
    await rm(path);
    await link(config, path);
    const { ctx } = setup();
    let fetched = false;
    ctx.fetch = async () => {
      fetched = true;
      return Response.json({});
    };
    await expect(uploadAttachment(ctx, "chat", path, undefined, undefined, review)).rejects.toThrow("changed after it was checked");
    await expect(uploadAttachment(ctx, "chat", path)).rejects.toThrow("cld's configuration is never available");
    expect(fetched).toBeFalse();
  } finally {
    if (previous === undefined) delete process.env.CLD_CONFIG;
    else process.env.CLD_CONFIG = previous;
    await rm(directory, { recursive: true, force: true });
  }
});

test("chat file uploads accept images larger than the turn attachment limit", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cld-upload-test-"));
  const path = join(directory, "photo.png");
  const size = 11 * 1024 * 1024;
  try {
    await writeFile(path, Buffer.alloc(size));
    const { ctx } = setup();
    let fetched = false;
    ctx.fetch = async (url, init) => {
      fetched = true;
      expect(url).toEndWith("/conversations/chat/files");
      expect(init?.body).toBeInstanceOf(FormData);
      if (!(init?.body instanceof FormData)) throw new Error("Expected upload form");
      const file = init.body.get("file");
      expect(file).toBeInstanceOf(File);
      if (!(file instanceof File)) throw new Error("Expected uploaded file");
      expect(file.size).toBe(size);
      return Response.json({ file: { path: "/photo.png", mediaType: "image/png", size, version: 1 } });
    };
    expect(await uploadAttachment(ctx, "chat", path)).toEqual({
      type: "attachment",
      path: "/photo.png",
      mediaType: "image/png",
      size,
      version: 1,
    });
    expect(fetched).toBeTrue();
    await expect(validateLocalAttachments([path])).rejects.toThrow("Image attachment exceeds the 10 MB limit");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

const setup = () => {
  const requests: Array<{ path: string; body: unknown }> = [];
  const ctx: CloudCliContext = {
    args: [],
    flags: {},
    options: { server: "https://example.test", token: "test", profile: "test", output: "text" },
    getDefault: async () => undefined,
    setDefault: async () => {},
    createApiClient: () => {
      throw new Error("Unused");
    },
    fetch: async (path, init) => {
      requests.push({ path, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
      if (path.endsWith("/stream"))
        return new Response(
          `data: ${JSON.stringify({ v: 1, type: "turn_finished", conversationId: "chat", turnId: "turn", attempt: 1, seq: 1, status: "completed", error: null, messages: [] })}\n\n`,
        );
      if (path.endsWith("/turns")) return Response.json({ turn: { id: "turn", status: "queued", modelId: null } });
      throw new Error(`Unexpected request: ${path}`);
    },
    readJson: (response) => response.json(),
    print: () => {},
    error: () => {},
    write: async () => {},
    json: () => {},
    jsonLine: () => {},
    table: () => {},
  };
  return { ctx, requests };
};

const send = (ctx: CloudCliContext, body: object, onSubmitted?: () => void) =>
  submitAssistantTurn({ ctx, conversationId: "chat", path: "/conversations/chat/turns", watch: false, body, onSubmitted });
/** Answers the messages one after another, as the server would; everything else goes the usual way. */
const answers = (ctx: CloudCliContext, ...list: (() => Response)[]) => {
  const fetch = ctx.fetch;
  ctx.fetch = async (path, init) => {
    const usual = await fetch(path, init);
    return path.endsWith("/turns") ? (list.shift() ?? (() => usual))() : usual;
  };
};
const refused = (code: string, message: string) => () => Response.json({ code, message }, { status: 409 });

test("a message brings its own content, local context and Skills, and touches no draft", async () => {
  const { ctx, requests } = setup();
  const client = { kind: "cli", cwd: "/work", os: "Linux", shell: "/bin/bash", localTools: "ask" };
  const localContext = {
    instructions: [{ path: "/work/AGENTS.md", content: "Work carefully." }],
    skills: [{ name: "finance", description: "Bookkeeping", scope: "project" }],
    selectedSkills: [],
  };
  const resource = { type: "resource", ref: { type: "core.ai.skill", id: "skill1" }, title: "finance" };
  await submitAssistantTurn({
    ctx,
    conversationId: "chat",
    path: "/conversations/chat/turns",
    watch: true,
    body: { message: "Organize", client, localContext, content: [resource], clientToolIds: ["local_read"] },
  });
  expect(requests.map(({ path }) => path)).toEqual(["/api/ai/conversations/chat/stream", "/api/ai/conversations/chat/turns"]);
  expect(requests[1]?.body).toEqual({
    key: expect.any(String),
    content: [{ type: "text", text: "Organize" }, resource],
    client,
    localContext,
    clientToolIds: ["local_read"],
  });
});

test("print submission sends no local client or context and notifies after acceptance", async () => {
  const { ctx, requests } = setup();
  let submitted = false;
  await send(ctx, { message: "Hello" }, () => {
    submitted = true;
  });
  expect(submitted).toBeTrue();
  expect(requests.map(({ body }) => body)).toEqual([
    { key: expect.any(String), content: [{ type: "text", text: "Hello" }], clientToolIds: [] },
  ]);
});

for (const code of ["turn_running", "queue_waiting", "queue_held"])
  test(`a message joins the queue of a busy chat under the same key and says that it waits (${code})`, async () => {
    const { ctx, requests } = setup();
    answers(ctx, refused(code, "Not now."), () => Response.json({ queued: true, id: "queued-1" }));
    const client = { kind: "cli", cwd: "/work", os: "Linux", shell: "/bin/bash", localTools: "ask" };
    const sent = await send(ctx, { message: "Continue", client, clientToolIds: ["local_read"] });
    expect(sent).toEqual({ queued: { queued: true, id: "queued-1" }, localTools: true });
    const [first, second] = requests.map(({ body }) => body as Record<string, unknown>);
    // The files and commands of this computer are gone by the time it runs, so the queue does not promise them.
    expect(second).toEqual({ key: first!.key, content: first!.content, queue: true });
    expect(queuedNotice({ localTools: true })).toContain("without the files and commands of this computer");
  });

/** Shows a refusal in the words of the server, as `cld` does. */
const showsRefusals = (ctx: CloudCliContext) => {
  ctx.readJson = async (response) => {
    const body = await response.json();
    if (!response.ok) throw new Error(body.message);
    return body;
  };
};
for (const [code, reason] of [
  ["turn_running", "Running turn already exists"],
  ["queue_waiting", "Queued messages must be sent first."],
  ["queue_held", "A person stopped this chat; only their next message resumes it."],
] as const)
  test(`a program that cannot join the queue hears why the chat did not take its message (${code})`, async () => {
    const { ctx, requests } = setup();
    showsRefusals(ctx);
    answers(ctx, refused(code, reason), refused("queue_person_only", "A program with an API key cannot join this queue."));
    await expect(send(ctx, { message: "Continue" })).rejects.toThrow(reason);
    expect(requests).toHaveLength(2);
  });

test("a message that cannot wait either shows why in the words of the server", async () => {
  const { ctx, requests } = setup();
  showsRefusals(ctx);
  answers(ctx, refused("queue_waiting", "Queued messages must be sent first."), refused("CONFLICT", "The queue is full."));
  await expect(send(ctx, { message: "Continue" })).rejects.toThrow("The queue is full.");
  expect(requests).toHaveLength(2);
});

test("after a lost answer the same message goes out again under the same key", async () => {
  const { ctx, requests } = setup();
  answers(
    ctx,
    () => {
      throw new TypeError("Connection lost");
    },
    () => new Response("Bad Gateway", { status: 502 }),
  );
  expect((await send(ctx, { message: "Once" })).submitted?.turn.id).toBe("turn");
  expect(requests).toHaveLength(3);
  expect(new Set(requests.map(({ body }) => JSON.stringify(body))).size).toBe(1);
}, 10_000);
