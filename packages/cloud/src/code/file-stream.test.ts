import { expect, test } from "bun:test";
import { generateCodeSdk } from "./generator";

test.each(["text", "bytes"])("c.file accepts a lazy stream without collecting the file (%s)", async (format) => {
  const sdk = generateCodeSdk([], { mode: "personal" });
  const runtime = await import(`data:text/javascript;base64,${Buffer.from(`${sdk.runtime}\n// ${format}`).toString("base64")}`);
  const encoder = new TextEncoder();
  let produced = 0;
  runtime.app.get("/inventory.csv", (c: { file(body: AsyncIterable<string | Uint8Array>, options: { name: string }): Response }) =>
    c.file(
      (async function* () {
        yield "id;name\r\n";
        for (let i = 0; i < 100_000; i++) {
          produced++;
          const row = `${i};Inventory ${i}\r\n`;
          yield format === "text" ? row : encoder.encode(row);
        }
      })(),
      { name: "inventory.csv" },
    ),
  );
  const result = await runtime.__codeSdk.run("route:GET:/inventory.csv", {
    method: "GET",
    path: "/inventory.csv",
    query: "",
    contentType: "text/plain",
    body: "",
    params: {},
    user: null,
  });
  expect(result.body).toBeInstanceOf(ReadableStream);
  const reader = result.body.getReader();
  let largest = 0;
  const first = await reader.read();
  expect(first.done).toBe(false);
  expect(produced).toBeLessThan(100_000);
  let size = first.value.byteLength;
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    largest = Math.max(largest, part.value.byteLength);
    size += part.value.byteLength;
  }
  expect(produced).toBe(100_000);
  expect(size).toBeGreaterThan(128 * 1024);
  expect(largest).toBeLessThanOrEqual(64 * 1024);
});

test("small text, bytes, iterables and ReadableStreams retain their exact bytes", async () => {
  const sdk = generateCodeSdk([], { mode: "personal" });
  const runtime = await import(`data:text/javascript;base64,${Buffer.from(sdk.runtime + "\n// small files").toString("base64")}`);
  const bytes = new TextEncoder().encode("€;Büro\r\n");
  const bodies = [
    "€;Büro\r\n",
    bytes,
    bytes.buffer,
    ["€;", bytes.subarray(4)],
    new ReadableStream({
      start(controller) {
        controller.enqueue(bytes);
        controller.close();
      },
    }),
  ];
  for (const [index, body] of bodies.entries()) {
    const path = `/small-${index}`;
    runtime.app.get(path, (c: { file(body: unknown, options: { name: string }): Response }) => c.file(body, { name: "small.csv" }));
    const result = await runtime.__codeSdk.run(`route:GET:${path}`, {
      method: "GET",
      path,
      query: "",
      contentType: "text/plain",
      body: "",
      params: {},
      user: null,
    });
    expect([...new Uint8Array(await new Response(result.body).arrayBuffer())]).toEqual([...bytes]);
  }
});

test("cancelling the consumer closes a file generator", async () => {
  const sdk = generateCodeSdk([], { mode: "personal" });
  const runtime = await import(`data:text/javascript;base64,${Buffer.from(sdk.runtime + "\n// cancellation").toString("base64")}`);
  let closed = false;
  runtime.app.get("/", (c: { file(body: AsyncIterable<string>, options: { name: string }): Response }) =>
    c.file(
      (async function* () {
        try {
          while (true) yield "x".repeat(65536);
        } finally {
          closed = true;
        }
      })(),
      { name: "file.csv" },
    ),
  );
  const result = await runtime.__codeSdk.run("route:GET:/", {
    method: "GET",
    path: "/",
    query: "",
    contentType: "text/plain",
    body: "",
    params: {},
    user: null,
  });
  const reader = result.body.getReader();
  await reader.read();
  await reader.cancel();
  expect(closed).toBe(true);
});
