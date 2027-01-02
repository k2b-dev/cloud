import { expect, test } from "bun:test";
import { aiRecordingPath, conversationFileSource } from "./file-source";

test("conversation file uploads preserve the selected directory", async () => {
  const original = globalThis.fetch;
  const requests: Array<{ path: string; directory: FormDataEntryValue | null; name: string }> = [];
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!(init?.body instanceof FormData)) throw new Error("Expected multipart upload");
      const file = init.body.get("file");
      if (!(file instanceof File)) throw new Error("Expected file");
      requests.push({ path: String(input), directory: init.body.get("directory"), name: file.name });
      return Response.json({ file: { path: "/files/results-2.csv" } });
    },
    { preconnect: original.preconnect },
  );
  try {
    await conversationFileSource("/api/ai", "test-chat").upload!("/files", [new File(["x"], "results.csv")]);
    expect(requests).toEqual([{ path: "/api/ai/conversations/test-chat/files", directory: "/files", name: "results.csv" }]);
  } finally {
    globalThis.fetch = original;
  }
});

test("CSV previews preserve non-UTF8 bytes for decoding preferences", async () => {
  const original = globalThis.fetch;
  const bytes = Uint8Array.from([110, 97, 109, 101, 59, 118, 10, 83, 252, 100, 59, 49]);
  globalThis.fetch = Object.assign(async () => new Response(bytes, { headers: { "content-type": "text/csv" } }), {
    preconnect: original.preconnect,
  });
  try {
    const preview = await conversationFileSource("/api/ai", "test-chat").read("/sales.csv");
    expect(preview.encoding).toBe("base64");
    expect(Uint8Array.from(atob(preview.content), (character) => character.charCodeAt(0))).toEqual(bytes);
  } finally {
    globalThis.fetch = original;
  }
});

test("a recording is read, downloaded and deleted at its own address, and a file at the address of files", async () => {
  const original = globalThis.fetch;
  const requests: string[] = [];
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push(`${init?.method ?? "GET"} ${String(input)}`);
      return init?.method === "DELETE"
        ? Response.json({ deleted: true })
        : new Response("RIFF", { headers: { "content-type": "audio/wav" } });
    },
    { preconnect: original.preconnect },
  );
  try {
    const source = conversationFileSource("/api/ai", "test-chat");
    const recording = aiRecordingPath({ id: "Rec001", name: "Recording.wav" });
    const at = "/api/ai/conversations/test-chat/recordings/Rec001";
    expect((await source.read(recording)).mediaType).toBe("audio/wav");
    expect(source.downloadHref?.(recording)).toBe(`${at}/content`);
    await source.remove?.(recording);
    // A file can have any name, also one that looks like a recording.
    await source.remove?.("/recording:1/Recording.wav");
    expect(requests).toEqual([
      `GET ${at}/content`,
      `DELETE ${at}`,
      "DELETE /api/ai/conversations/test-chat/files?path=%2Frecording%3A1%2FRecording.wav",
    ]);
  } finally {
    globalThis.fetch = original;
  }
});
