import { expect, spyOn, test } from "bun:test";
import { buffer } from "node:stream/consumers";
import type { ProviderConnectionInput } from "../contracts";
import { imapSmtpConnector } from "./connectors";
import { downloadSourceInPieces, nextPieceBytes } from "./source-pieces";

const KB = 1024;
const MB = 1024 * KB;
const runtime: ProviderConnectionInput = {
  name: "Example",
  email: "mail@example.test",
  username: "mail@example.test",
  imap: { host: "mail.example.test", port: 993, tlsMode: "implicit" },
  smtp: { host: "mail.example.test", port: 465, tlsMode: "implicit" },
  secret: { kind: "password", password: "secret" },
};

test("a piece takes about a second at the speed of the last one, between 256 KB and 4 MB", () => {
  expect(nextPieceBytes(1 * MB, 500)).toBe(2 * MB);
  expect(nextPieceBytes(1 * MB, 2_000)).toBe(512 * KB);
  expect(nextPieceBytes(1 * MB, 60_000)).toBe(256 * KB);
  expect(nextPieceBytes(4 * MB, 10)).toBe(4 * MB);
  expect(nextPieceBytes(1 * MB, 0)).toBe(4 * MB);
});

test("the last try of a piece asks for 64 KB, for a connection that breaks at more", async () => {
  const source = Buffer.alloc(60 * KB, "x");
  const asked: number[] = [];
  const spies = [
    spyOn(imapSmtpConnector, "withSession").mockImplementation((config, work) => work(config)),
    spyOn(imapSmtpConnector, "fetchSourcePiece").mockImplementation(async (_config, _path, { start, maxBytes }) => {
      asked.push(maxBytes);
      if (maxBytes > 100 * KB) throw Object.assign(new Error("Connection not available"), { code: "NoConnection" });
      return { bytes: source.subarray(start, start + maxBytes), size: source.length };
    }),
  ];
  try {
    const loaded = await downloadSourceInPieces({
      runtime,
      folderPath: "INBOX",
      uidValidity: "10",
      uid: 7,
      turnWanted: async () => false,
      yieldTurn: async () => undefined,
      deliver: buffer,
      signal: new AbortController().signal,
    });
    expect(loaded?.result).toEqual(source);
    expect(asked).toEqual([1 * MB, 256 * KB, 64 * KB]);
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
}, 20_000);
