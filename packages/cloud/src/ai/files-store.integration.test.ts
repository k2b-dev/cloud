import { beforeAll, expect, test } from "bun:test";
import { tinyJpeg, withCameraMetadata } from "../../../../scripts/fixtures/image-metadata";
import { databaseSuite } from "../../../../scripts/fixtures/test-infra";
import { sql } from "../runtime/clients";
import { aiFileContentVersion } from "./file-content-version";
import { createCloudAiReadFileTool } from "./file-tools";
import {
  aiFileStore,
  createAiConversationArtifact,
  createAiConversationView,
  normalizeAiFilePath,
  writeAiConversationFile,
} from "./files-store";
import { migrateCloudAi } from "./migrate";
import { aiConversations } from "./store";

/** Reported as skipped rather than silently passing when the backing service is absent. */
const suite = databaseSuite();

const insertUser = async () => {
  const suffix = crypto.randomUUID();
  const [row] = await sql<{ id: string }[]>`
    INSERT INTO auth.users (uid, provider, profile, display_name, mail, given_name, sn)
    VALUES (${`ai-files-${suffix}`}, 'local', 'user', 'AI Files Test', ${`ai-files-${suffix}@example.test`}, 'AI', 'Files')
    RETURNING id
  `;
  return row!.id;
};

const bytes = (text: string) => new TextEncoder().encode(text);

suite("aiFileStore integration", () => {
  beforeAll(async () => {
    await migrateCloudAi();
  });
  test("run views are validated, deterministic, idempotent and protected from model writes", async () => {
    const ownerUserId = await insertUser();
    const conversation = await aiConversations.createConversation({ asker: { storedPersonId: ownerUserId } });
    const input = {
      conversationId: conversation.id,
      asker: { storedPersonId: ownerUserId },
      turnId: "turn",
      runId: "run",
      index: 0,
      view: {
        version: 1,
        blocks: [
          {
            kind: "Table",
            title: "München Prices!",
            columns: [{ path: ["price"], label: "Price", type: "number" }],
            rows: [{ price: 12 }],
          },
        ],
      },
    };
    const table = input.view.blocks[0]!;
    try {
      const first = await createAiConversationView(input);
      expect(first.path).toMatch(/^\/views\/munchen-prices-[a-f0-9]{8}\.view\.json$/);
      expect(first).toEqual(await createAiConversationView(input));
      expect(first).toMatchObject({ title: "München Prices!", summary: expect.any(String) });
      expect((await aiFileStore.stat({ conversationId: conversation.id, path: first.path }))?.version).toBe(1);
      // The shared validator names the field to change, as Gustav's show tool does.
      await expect(
        createAiConversationView({
          ...input,
          view: { version: 1, blocks: [{ ...table, columns: [{ path: ["price"], label: "Price", type: "money" }] }] },
        }),
      ).rejects.toMatchObject({
        name: "AiViewInvalidError",
        issues: [expect.stringMatching(/^blocks\.0\.columns\.0\.type: /)],
      });
      await expect(
        createAiConversationArtifact({
          conversationId: conversation.id,
          asker: { storedPersonId: ownerUserId },
          path: first.path,
          bytes: bytes("{}"),
          mediaType: "application/json",
          producerCallKey: "foreign",
        }),
      ).rejects.toThrow("The /views folder");
      await expect(
        writeAiConversationFile({
          conversationId: conversation.id,
          asker: { storedPersonId: ownerUserId },
          path: first.path,
          bytes: bytes("{}"),
          mediaType: "application/json",
          expectedVersion: null,
        }),
      ).rejects.toThrow("The /views folder");
      await expect(
        createAiConversationView({
          ...input,
          index: 2,
          view: { version: 1, blocks: [{ ...table, title: "Oversized", rows: [{ price: "x".repeat(1024 * 1024) }] }] },
        }),
      ).rejects.toMatchObject({ name: "AiViewInvalidError", message: expect.stringContaining("a view holds at most 256 KiB") });
      const key = "turn:run:1";
      const digest = new Bun.CryptoHasher("sha256").update(key).digest("hex").slice(0, 8);
      await aiFileStore.createUserUpload({
        conversationId: conversation.id,
        path: `/views/munchen-prices-${digest}.view.json`,
        bytes: bytes("foreign"),
        mediaType: "application/json",
      });
      await expect(createAiConversationView({ ...input, index: 1 })).rejects.toMatchObject({ code: "CONFLICT" });
    } finally {
      await sql`DELETE FROM ai.conversations WHERE id=${conversation.id}::uuid`;
      await sql`DELETE FROM auth.users WHERE id=${ownerUserId}::uuid`;
    }
  });
  test("complete image uploads and overwrites strip metadata and use the stored size", async () => {
    const userId = await insertUser();
    const conversation = await aiConversations.createConversation({ asker: { storedPersonId: userId } });
    try {
      const jpeg = await tinyJpeg();
      const input = {
        conversationId: conversation.id,
        path: "/photo.jpg",
        bytes: withCameraMetadata(jpeg, 1),
        mediaType: "application/octet-stream",
      };
      const uploaded = await aiFileStore.createUserUpload(input);
      expect(uploaded.size).toBe(jpeg.length);
      expect((await aiFileStore.read(input))?.bytes).toEqual(jpeg);
      await aiFileStore.write({ ...input, origin: "user", allowUserOverwrite: true });
      expect((await aiFileStore.read(input))?.bytes).toEqual(jpeg);
      const artifactInput = { ...input, path: "/tool.jpg", producerCallKey: "photo:call" };
      const artifact = await aiFileStore.createToolArtifact(artifactInput);
      expect(artifact).toMatchObject({ size: jpeg.length, mediaType: "application/octet-stream" });
      expect((await aiFileStore.read(artifactInput))?.bytes).toEqual(jpeg);
      expect(await aiFileStore.createToolArtifact(artifactInput)).toEqual(artifact);
      const binaryInput = { ...input, path: "/scan.bin" };
      await aiFileStore.createUserUpload(binaryInput);
      expect((await aiFileStore.read(binaryInput))?.bytes).toEqual(input.bytes);
      await expect(aiFileStore.createUserUpload({ ...input, bytes: input.bytes.subarray(0, 30) })).rejects.toMatchObject({ status: 422 });
      await expect(aiFileStore.write({ ...input, bytes: input.bytes.subarray(0, 30) })).rejects.toMatchObject({ status: 422 });
    } finally {
      await sql`DELETE FROM ai.conversations WHERE id=${conversation.id}::uuid`;
      await sql`DELETE FROM auth.users WHERE id=${userId}::uuid`;
    }
  });

  test("versioned chat file transfers protect user uploads and resolve concurrent writes", async () => {
    const userId = await insertUser();
    const conversation = await aiConversations.createConversation({ asker: { storedPersonId: userId } });
    const input = {
      conversationId: conversation.id,
      asker: { storedPersonId: userId },
      path: "/invoice.pdf",
      bytes: new Uint8Array([0, 255]),
      mediaType: "application/pdf",
    };
    try {
      await aiFileStore.write({ ...input, origin: "user" });
      const file = (await aiFileStore.read(input))!;
      expect(await aiFileStore.read({ ...input, maxBytes: file.size - 1 })).toBeNull();
      expect(await aiFileStore.read({ ...input, version: file.version + 1 })).toBeNull();
      expect((await aiFileStore.read({ ...input, version: file.version, maxBytes: file.size }))?.bytes).toEqual(file.bytes);
      const version = aiFileContentVersion({ ...file, id: `${conversation.id}:${input.path}:${file.version}` });
      await expect(writeAiConversationFile({ ...input, expectedVersion: null })).rejects.toThrow("version conflict");
      const results = await Promise.allSettled([
        writeAiConversationFile({ ...input, expectedVersion: version, bytes: bytes("first") }),
        writeAiConversationFile({ ...input, expectedVersion: version, bytes: bytes("second") }),
      ]);
      expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
      expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
      expect((await aiFileStore.read(input))!.origin).toBe("user");
      await expect(
        writeAiConversationFile({ ...input, asker: { storedPersonId: crypto.randomUUID() }, expectedVersion: version }),
      ).rejects.toThrow("access denied");
      const page = await aiFileStore.list({ conversationId: conversation.id, limit: 1 });
      expect(page.map((file) => file.path)).toEqual([input.path]);
    } finally {
      await sql`DELETE FROM ai.conversations WHERE id=${conversation.id}::uuid`;
      await sql`DELETE FROM auth.users WHERE id=${userId}::uuid`;
    }
  });

  test("tool artifacts reuse an identical unedited call output and reject foreign or edited files", async () => {
    const userId = await insertUser();
    const conversation = await aiConversations.createConversation({ asker: { storedPersonId: userId } });
    const input = {
      conversationId: conversation.id,
      path: "/transcript.txt",
      bytes: bytes("speech"),
      producerCallKey: "turn:call",
      mediaType: "text/plain",
    };
    try {
      const first = await aiFileStore.createToolArtifact(input);
      expect(await aiFileStore.createToolArtifact(input)).toEqual(first);
      expect(await aiFileStore.list({ conversationId: conversation.id })).toHaveLength(1);
      await expect(aiFileStore.createToolArtifact({ ...input, producerCallKey: "other" })).rejects.toThrow();
      await expect(aiFileStore.createToolArtifact({ ...input, bytes: bytes("different") })).rejects.toThrow();
      await aiFileStore.write({ ...input, bytes: bytes("edited") });
      await expect(aiFileStore.createToolArtifact(input)).rejects.toThrow();
      expect(new TextDecoder().decode((await aiFileStore.read(input))!.bytes)).toBe("edited");
    } finally {
      await sql`DELETE FROM ai.conversations WHERE id = ${conversation.id}::uuid`;
      await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
    }
  });
  test("allocates distinct paths for concurrent same-named user uploads", async () => {
    const userId = await insertUser();
    const conversation = await aiConversations.createConversation({ asker: { storedPersonId: userId } });

    try {
      const uploads = await Promise.all(
        Array.from({ length: 3 }, (_, index) =>
          aiFileStore.createUserUpload({
            conversationId: conversation.id,
            path: "/pasted-text.txt",
            bytes: bytes(`paste ${index}`),
            mediaType: "text/plain",
          }),
        ),
      );

      expect(uploads.map((file) => file.path).sort()).toEqual(["/pasted-text-2.txt", "/pasted-text-3.txt", "/pasted-text.txt"]);
      expect(uploads.every((file) => file.origin === "user")).toBe(true);
    } finally {
      await sql`DELETE FROM ai.conversations WHERE id = ${conversation.id}::uuid`;
      await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
    }
  });

  test("allocates distinct assistant file paths without replacing user uploads", async () => {
    const userId = await insertUser();
    const conversation = await aiConversations.createConversation({ asker: { storedPersonId: userId } });

    try {
      await aiFileStore.createUserUpload({
        conversationId: conversation.id,
        path: "/imports/report.pdf",
        bytes: bytes("user source"),
        mediaType: "application/pdf",
      });
      const fetched = await Promise.all(
        Array.from({ length: 2 }, (_, index) =>
          aiFileStore.createAssistantFile({
            conversationId: conversation.id,
            path: "/imports/report.pdf",
            bytes: bytes(`fetched ${index}`),
            mediaType: "application/pdf",
          }),
        ),
      );

      expect(fetched.map((file) => file.path).sort()).toEqual(["/imports/report-2.pdf", "/imports/report-3.pdf"]);
      expect(fetched.every((file) => file.origin === "assistant")).toBe(true);
      expect(
        new TextDecoder().decode((await aiFileStore.read({ conversationId: conversation.id, path: "/imports/report.pdf" }))!.bytes),
      ).toBe("user source");
    } finally {
      await sql`DELETE FROM ai.conversations WHERE id = ${conversation.id}::uuid`;
      await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
    }
  });

  test("write, stat, slice reads, rename, remove, totals", async () => {
    const userId = await insertUser();
    const conversation = await aiConversations.createConversation({ asker: { storedPersonId: userId } });

    try {
      await aiFileStore.write({
        conversationId: conversation.id,
        path: "/data.csv",
        bytes: bytes("a,b\n1,2\n3,4\n"),
        mediaType: "text/csv",
      });
      const stat = await aiFileStore.stat({ conversationId: conversation.id, path: "/data.csv" });
      expect(stat?.size).toBe(12);
      expect(stat?.mediaType).toBe("text/csv");

      // Partial read: bytes 4..9 without loading the whole value.
      const slice = await aiFileStore.readSlice({ conversationId: conversation.id, path: "/data.csv", offset: 4, length: 4 });
      expect(new TextDecoder().decode(slice!)).toBe("1,2\n");

      await aiFileStore.append({ conversationId: conversation.id, path: "/data.csv", bytes: bytes("5,6\n") });
      const all = await aiFileStore.readAll({ conversationId: conversation.id, path: "/data.csv" });
      expect(new TextDecoder().decode(all!)).toEndWith("5,6\n");

      await aiFileStore.write({ conversationId: conversation.id, path: "/out/report.md", bytes: bytes("# Report\n") });
      const listed = await aiFileStore.list({ conversationId: conversation.id, prefix: "/out" });
      expect(listed.map((entry) => entry.path)).toEqual(["/out/report.md"]);

      expect(await aiFileStore.totalBytes(conversation.id)).toBe(16 + 9);

      const renamed = await aiFileStore.rename({ conversationId: conversation.id, from: "/out/report.md", to: "/report.md" });
      expect(renamed).toBe("renamed");

      const removed = await aiFileStore.remove({ conversationId: conversation.id, path: "/data.csv" });
      expect(removed).toBe(1);
      expect(await aiFileStore.stat({ conversationId: conversation.id, path: "/data.csv" })).toBeNull();
    } finally {
      await sql`DELETE FROM ai.conversations WHERE id = ${conversation.id}::uuid`;
      await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
    }
  });

  test("enforces per-file and per-conversation limits in the store", async () => {
    const userId = await insertUser();
    const conversation = await aiConversations.createConversation({ asker: { storedPersonId: userId } });

    try {
      await expect(
        aiFileStore.write({ conversationId: conversation.id, path: "/big.bin", bytes: bytes("xxxxxxxxxx"), maxFileBytes: 5 }),
      ).rejects.toThrow(/per-file limit/);

      await aiFileStore.write({ conversationId: conversation.id, path: "/a.bin", bytes: bytes("12345"), maxConversationBytes: 8 });
      await expect(
        aiFileStore.write({ conversationId: conversation.id, path: "/b.bin", bytes: bytes("12345"), maxConversationBytes: 8 }),
      ).rejects.toThrow(/storage limit/);
      // Overwriting the same path counts the replaced size, not double.
      await aiFileStore.write({ conversationId: conversation.id, path: "/a.bin", bytes: bytes("1234567"), maxConversationBytes: 8 });
    } finally {
      await sql`DELETE FROM ai.conversations WHERE id = ${conversation.id}::uuid`;
      await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
    }
  });

  test("keeps user uploads user-owned and blocks assistant overwrites", async () => {
    const userId = await insertUser();
    const conversation = await aiConversations.createConversation({ asker: { storedPersonId: userId } });

    try {
      await aiFileStore.write({
        conversationId: conversation.id,
        path: "/photo.png",
        bytes: bytes("user"),
        mediaType: "image/png",
        origin: "user",
      });
      await expect(
        aiFileStore.write({ conversationId: conversation.id, path: "/photo.png", bytes: bytes("assistant"), origin: "assistant" }),
      ).rejects.toThrow(/user-uploaded/);

      await aiFileStore.write({
        conversationId: conversation.id,
        path: "/photo.png",
        bytes: bytes("edited"),
        mediaType: "image/png",
        origin: "user",
        allowUserOverwrite: true,
      });
      expect((await aiFileStore.stat({ conversationId: conversation.id, path: "/photo.png" }))?.origin).toBe("user");
    } finally {
      await sql`DELETE FROM ai.conversations WHERE id = ${conversation.id}::uuid`;
      await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
    }
  });

  test("copyToConversation carries the VFS into a fork", async () => {
    const userId = await insertUser();
    const source = await aiConversations.createConversation({ asker: { storedPersonId: userId } });
    const target = await aiConversations.createConversation({ asker: { storedPersonId: userId } });

    try {
      await aiFileStore.write({ conversationId: source.id, path: "/a.txt", bytes: bytes("hello"), origin: "user" });
      await aiFileStore.write({ conversationId: source.id, path: "/b.txt", bytes: bytes("world") });
      const copied = await aiFileStore.copyToConversation({ sourceConversationId: source.id, targetConversationId: target.id });
      expect(copied).toBe(2);
      const all = await aiFileStore.readAll({ conversationId: target.id, path: "/b.txt" });
      expect(new TextDecoder().decode(all!)).toBe("world");
    } finally {
      await sql`DELETE FROM ai.conversations WHERE id = ${source.id}::uuid`;
      await sql`DELETE FROM ai.conversations WHERE id = ${target.id}::uuid`;
      await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
    }
  });

  test("migrates historical inline images into referenced user files", async () => {
    const userId = await insertUser();
    const conversation = await aiConversations.createConversation({ asker: { storedPersonId: userId } });

    try {
      await aiConversations.submitChatTurn({
        conversationId: conversation.id,
        modelId: "legacy-test",
        runConfig: {
          kind: "chat",
          input: [{ type: "file", mediaType: "image/png", data: "AQID" }],
          toolSource: { kind: "none" },
        },
        userMessage: { role: "user", content: [{ type: "file", mediaType: "image/png", data: "AQID" }] },
      });
      await sql`UPDATE ai.turns SET status = 'completed' WHERE conversation_id = ${conversation.id}::uuid`;
      // Alpha installations stored the message as a JSON string inside jsonb; reproduce that historical layout.
      await sql`UPDATE ai.messages SET message = to_jsonb(message::text) WHERE conversation_id = ${conversation.id}::uuid AND role = 'user'`;

      const [before] = await sql<{ message: string; json_type: string; content_type: string | null }[]>`
        SELECT message, jsonb_typeof(message) AS json_type, jsonb_typeof(message->'content') AS content_type
        FROM ai.messages WHERE conversation_id = ${conversation.id}::uuid AND role = 'user'
      `;
      expect(typeof before?.message === "string" ? JSON.parse(before.message) : before?.message).toEqual({
        role: "user",
        content: [{ type: "file", mediaType: "image/png", data: "AQID" }],
      });
      expect(before).toMatchObject({ json_type: "string", content_type: null });

      await migrateCloudAi();

      const files = await aiFileStore.list({ conversationId: conversation.id });
      expect(files).toHaveLength(1);
      expect(files[0]).toMatchObject({ mediaType: "image/png", size: 3, origin: "user" });
      const [message] = await aiConversations.listMessages({ conversationId: conversation.id });
      const part = message?.message.role === "user" ? message.message.content[0] : null;
      expect(typeof part === "object" && part?.type === "text" ? part.text : null).toBe(
        `<attachment path="${files[0]?.path}" media-type="image/png" size="3" />`,
      );
      expect(JSON.stringify(message?.message)).not.toContain('"data":"AQID"');
      const [turn] = await sql<{ run_config: string }[]>`
        SELECT run_config FROM ai.turns WHERE conversation_id = ${conversation.id}::uuid
      `;
      const parsedConfig = typeof turn?.run_config === "string" ? JSON.parse(turn.run_config) : turn?.run_config;
      const serializedConfig = JSON.stringify(parsedConfig);
      expect(serializedConfig).toContain(`attachment path=\\"${files[0]?.path}\\" media-type=\\"image/png\\" size=\\"3\\"`);
      expect(serializedConfig).not.toContain('"data":"AQID"');
    } finally {
      await sql`DELETE FROM ai.conversations WHERE id = ${conversation.id}::uuid`;
      await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
    }
  });
});

suite("Unicode-equivalent file paths", () => {
  const nfd = "/Anlagevermo\u0308gen.txt";
  const nfc = "/Anlageverm\u00f6gen.txt";
  const insertRaw = (conversationId: string, path: string, text: string) =>
    sql`INSERT INTO ai.files (conversation_id, path, bytes, media_type, size, origin) VALUES (${conversationId}, ${path}, ${bytes(text)}, 'text/plain', ${text.length}, 'user')`;
  const readText = async (conversationId: string, path: string) => {
    const file = await aiFileStore.read({ conversationId, path });
    return file ? new TextDecoder().decode(file.bytes) : null;
  };

  test("uploads store NFC and the store and tools resolve either spelling", async () => {
    const userId = await insertUser();
    const conversation = await aiConversations.createConversation({ asker: { storedPersonId: userId } });
    try {
      const uploaded = await aiFileStore.createUserUpload({
        conversationId: conversation.id,
        path: normalizeAiFilePath(nfd)!,
        bytes: bytes("balance"),
        mediaType: "text/plain",
      });
      expect(uploaded.path).toBe(nfc);
      expect(await readText(conversation.id, nfc)).toBe("balance");
      expect(await readText(conversation.id, nfd)).toBe("balance");
      expect((await aiFileStore.stat({ conversationId: conversation.id, path: nfd }))?.path).toBe(nfc);

      const read = createCloudAiReadFileTool();
      if (read.location !== "server") throw new Error("Expected server tool");
      const context = {
        actor: { kind: "user", user: { id: userId } },
        conversationId: conversation.id,
        signal: new AbortController().signal,
      };
      for (const path of [nfd, nfc, nfd.slice(1)]) {
        const result = await read.run({ path, offset: 0, length: 1024 }, context as never);
        expect(result.content).toBe("balance");
      }

      const twin = await aiFileStore.createUserUpload({
        conversationId: conversation.id,
        path: nfc,
        bytes: bytes("again"),
        mediaType: "text/plain",
      });
      expect(twin.path).toBe("/Anlageverm\u00f6gen-2.txt");
      await aiFileStore.write({
        conversationId: conversation.id,
        path: nfd,
        bytes: bytes("edited"),
        origin: "user",
        allowUserOverwrite: true,
      });
      expect(await readText(conversation.id, nfc)).toBe("edited");
      expect((await aiFileStore.list({ conversationId: conversation.id })).map((file) => file.path).sort()).toEqual([twin.path, nfc]);
      expect(await aiFileStore.remove({ conversationId: conversation.id, path: nfd })).toBe(1);
      expect(await readText(conversation.id, nfc)).toBeNull();
    } finally {
      await sql`DELETE FROM ai.conversations WHERE id = ${conversation.id}::uuid`;
      await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
    }
  });

  test("migration normalizes legacy rows, keeps colliding twins, and refuses ambiguous lookups", async () => {
    const userId = await insertUser();
    const legacy = await aiConversations.createConversation({ asker: { storedPersonId: userId } });
    const colliding = await aiConversations.createConversation({ asker: { storedPersonId: userId } });
    const ambiguous = await aiConversations.createConversation({ asker: { storedPersonId: userId } });
    try {
      await insertRaw(legacy.id, nfd, "legacy");
      await insertRaw(colliding.id, nfd, "decomposed");
      await insertRaw(colliding.id, nfc, "precomposed");
      await insertRaw(ambiguous.id, "/a\u0308\u0304.txt", "first");
      await insertRaw(ambiguous.id, "/\u00e4\u0304.txt", "second");

      await migrateCloudAi();
      await migrateCloudAi();

      expect((await aiFileStore.list({ conversationId: legacy.id })).map((file) => file.path)).toEqual([nfc]);
      expect(await readText(legacy.id, nfc)).toBe("legacy");
      expect(await readText(legacy.id, nfd)).toBe("legacy");

      expect((await aiFileStore.list({ conversationId: colliding.id })).map((file) => file.path).sort()).toEqual([nfd, nfc].sort());
      expect(await readText(colliding.id, nfc)).toBe("precomposed");
      expect(await aiFileStore.remove({ conversationId: colliding.id, path: nfc })).toBe(1);
      expect(await readText(colliding.id, nfc)).toBe("decomposed");

      expect(await aiFileStore.list({ conversationId: ambiguous.id })).toHaveLength(2);
      await expect(readText(ambiguous.id, "/\u01df.txt")).rejects.toThrow("Ambiguous file path /\\u{1df}.txt");
      expect(await readText(ambiguous.id, "/a\u0308\u0304.txt")).toBe("first");
    } finally {
      await sql`DELETE FROM ai.conversations WHERE id IN (${legacy.id}::uuid, ${colliding.id}::uuid, ${ambiguous.id}::uuid)`;
      await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
    }
  });
});
