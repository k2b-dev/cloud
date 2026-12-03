import { expect, test } from "bun:test";
import { RsqlImportLimitError, rsqlImportBody } from "./rsql-import";

test("frames a SQLite upload without reading the whole source before consumption", async () => {
  let produced = 0;
  const source = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        produced++;
        if (produced > 4) controller.close();
        else controller.enqueue(new Uint8Array([produced]));
      },
    },
    { highWaterMark: 0 },
  );
  const { body, contentType } = rsqlImportBody(source, 4);
  const reader = body.getReader();
  const first = await reader.read();
  expect(new TextDecoder().decode(first.value)).toContain('name="file"; filename="database.sqlite"');
  expect(produced).toBeLessThan(4);
  const parts: Uint8Array[] = [];
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    parts.push(part.value);
  }
  expect(parts.slice(0, 4).map((part) => part[0])).toEqual([1, 2, 3, 4]);
  const boundary = contentType.split("boundary=")[1];
  expect(new TextDecoder().decode(parts.at(-1))).toBe(`\r\n--${boundary}--\r\n`);
});

test("a quota overflow cancels the source and never forwards the overflowing chunk", async () => {
  let cancelled = false;
  const source = new ReadableStream<Uint8Array>({
    pull(controller) {
      controller.enqueue(new Uint8Array(4));
    },
    cancel() {
      cancelled = true;
    },
  });
  const reader = rsqlImportBody(source, 5).body.getReader();
  await reader.read();
  expect((await reader.read()).value?.length).toBe(4);
  await expect(reader.read()).rejects.toBeInstanceOf(RsqlImportLimitError);
  expect(cancelled).toBe(true);
});

test("cancelling the multipart stream cancels the producer", async () => {
  let reason: unknown;
  const source = new ReadableStream<Uint8Array>({
    cancel(value) {
      reason = value;
    },
  });
  await rsqlImportBody(source, 1).body.cancel("stopped");
  expect(reason).toBe("stopped");
});

test("unlimited, fractional and invalid storage quotas are refused before reading", () => {
  for (const limit of [0, -1, 1.5, Number.POSITIVE_INFINITY, Number.NaN]) {
    expect(() => rsqlImportBody(new ReadableStream(), limit)).toThrow(TypeError);
  }
});
