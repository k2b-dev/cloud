import { describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import type { Socket } from "bun";
import { ImapFlow, type MailboxObject } from "imapflow";
import { BoundedAsyncQueue, openImapChangeListener } from "./imap-listener";
import { listenOnImapSession, trackImapSession } from "./imap-smtp";

class FakeImapClient extends EventEmitter {
  readonly capabilities = new Map<string, boolean>();
  readonly enabled = new Set<string>();
  usable = true;
  closed = false;
  logoutCalls = 0;
  errorHandlersDuringLogout = 0;
  idleCalls = 0;
  idleResults: (boolean | undefined)[] = [];
  #resolveIdle: ((value: boolean) => void) | null = null;
  mailboxOpenOptions: Record<string, unknown> | undefined;
  mailbox: MailboxObject = {
    path: "INBOX",
    delimiter: "/",
    flags: new Set(),
    uidValidity: 7n,
    uidNext: 12,
    exists: 11,
  };

  constructor(capabilities: string[]) {
    super();
    for (const capability of capabilities) {
      this.capabilities.set(capability, true);
      this.enabled.add(capability);
    }
    if (capabilities.includes("QRESYNC")) {
      this.mailbox = Object.assign(this.mailbox, { qresync: true });
    }
  }

  async mailboxOpen(_path: string, options?: Record<string, unknown>): Promise<MailboxObject> {
    this.mailboxOpenOptions = options;
    return this.mailbox;
  }

  async idle(): Promise<boolean | undefined> {
    this.idleCalls += 1;
    if (this.idleResults.length > 0) return this.idleResults.shift();
    return new Promise<boolean>((resolve) => {
      this.#resolveIdle = resolve;
    });
  }

  async logout(): Promise<void> {
    this.logoutCalls += 1;
    this.errorHandlersDuringLogout = this.listenerCount("error");
    this.usable = false;
    this.closed = true;
    this.#resolveIdle?.(false);
    this.#resolveIdle = null;
  }

  close(): void {
    this.usable = false;
    this.closed = true;
    this.#resolveIdle?.(false);
    this.#resolveIdle = null;
  }
}

const request = {
  folderPath: "INBOX",
  uidValidity: "7",
  highestModseq: "42",
  maxPendingHints: 8,
} as const;

describe("IMAP push listener", () => {
  test("requests QRESYNC and emits typed folder hints", async () => {
    const client = new FakeImapClient(["IDLE", "QRESYNC", "CONDSTORE"]);
    const listener = await openImapChangeListener(client as unknown as ImapFlow, request);
    expect(listener.mode).toBe("qresync");
    expect(client.mailboxOpenOptions).toMatchObject({
      readOnly: true,
      uidValidity: 7n,
      changedSince: 42n,
    });

    client.emit("exists", { path: "INBOX", count: 12, prevCount: 11 });
    client.emit("flags", { path: "INBOX", seq: 1, uid: 4, modseq: 43n, flags: new Set(["\\Seen"]) });
    client.emit("expunge", { path: "INBOX", uid: 3, vanished: true });

    const iterator = listener.hints[Symbol.asyncIterator]();
    await expect(iterator.next()).resolves.toEqual({
      done: false,
      value: { type: "folder_changed", cause: "exists", folderPath: "INBOX", uid: null, modseq: null },
    });
    await expect(iterator.next()).resolves.toEqual({
      done: false,
      value: { type: "folder_changed", cause: "flags", folderPath: "INBOX", uid: 4, modseq: "43" },
    });
    await expect(iterator.next()).resolves.toEqual({
      done: false,
      value: { type: "folder_changed", cause: "vanished", folderPath: "INBOX", uid: 3, modseq: null },
    });
    await listener.close();
    expect(client.logoutCalls).toBe(1);
  });

  test("falls back to polling without IDLE and reports UIDVALIDITY changes", async () => {
    const client = new FakeImapClient([]);
    client.mailbox = { ...client.mailbox, uidValidity: 9n };
    const listener = await openImapChangeListener(client as unknown as ImapFlow, request);
    expect(listener.mode).toBe("poll");
    const hint = await listener.hints[Symbol.asyncIterator]().next();
    expect(hint).toEqual({
      done: false,
      value: {
        type: "folder_changed",
        cause: "uidvalidity_changed",
        folderPath: "INBOX",
        uid: null,
        modseq: null,
      },
    });
    await listener.close();
  });

  test("re-enters IDLE after a successful cycle", async () => {
    const client = new FakeImapClient(["IDLE"]);
    client.idleResults.push(undefined);
    const listener = await openImapChangeListener(client as unknown as ImapFlow, request);
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(client.idleCalls).toBe(2);
    await listener.close();
  });

  test("fails bounded queues closed with a single overflow marker", async () => {
    const queue = new BoundedAsyncQueue<number>(2);
    expect(queue.push(1)).toBe(true);
    expect(queue.push(2)).toBe(true);
    expect(queue.push(3)).toBe(false);
    queue.replaceAndClose(99);
    await expect(queue.next()).resolves.toEqual({ done: false, value: 99 });
    await expect(queue.next()).resolves.toEqual({ done: true, value: undefined });
  });

  test("shares close work and retains transport error handling through logout", async () => {
    const client = new FakeImapClient(["IDLE"]);
    const listener = await openImapChangeListener(client as unknown as ImapFlow, request);
    const first = listener.close();
    const second = listener.close();
    expect(first).toBe(second);
    await first;
    expect(client.logoutCalls).toBe(1);
    expect(client.errorHandlersDuringLogout).toBe(1);
    expect(client.listenerCount("error")).toBe(0);
    expect(client.listenerCount("close")).toBe(0);
  });
});

/** A server that opens INBOX with `opening` and then says what the test tells it to, as text over a real socket. */
const talkingServer = ({ qresync = true, opening = ["* 8 EXISTS"] }: { qresync?: boolean; opening?: string[] } = {}) => {
  const extensions = `IDLE${qresync ? " ENABLE CONDSTORE QRESYNC" : ""}`;
  const idling = Promise.withResolvers<Socket<{ received: string }>>();
  let idleTag = "";
  const server = Bun.listen<{ received: string }>({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      open: (socket) => {
        socket.data = { received: "" };
        socket.write(`* OK [CAPABILITY IMAP4rev1 ${extensions}] ready\r\n`);
      },
      data: (socket, chunk) => {
        const lines = (socket.data.received + chunk.toString()).split("\r\n");
        socket.data.received = lines.pop()!;
        for (const line of lines) {
          const [tag, command] = line.split(" ");
          if (tag === "DONE") {
            socket.write(`${idleTag} OK done\r\n`);
            continue;
          }
          if (command === "IDLE") {
            idleTag = tag!;
            socket.write("+ idling\r\n");
            idling.resolve(socket);
            continue;
          }
          const answers: Record<string, string[]> = {
            CAPABILITY: [`* CAPABILITY IMAP4rev1 ${extensions}`],
            ENABLE: ["* ENABLED CONDSTORE QRESYNC"],
            LIST: ['* LIST () "/" INBOX'],
            EXAMINE: ["* FLAGS (\\Seen)", "* OK [UIDVALIDITY 7] ok", "* OK [UIDNEXT 12] ok", "* OK [HIGHESTMODSEQ 42] ok", ...opening],
          };
          socket.write([...(answers[command!] ?? []), `${tag} OK done`, ""].join("\r\n"));
        }
      },
    },
  });
  const connect = () =>
    listenOnImapSession(
      trackImapSession(
        new ImapFlow({
          host: "127.0.0.1",
          port: server.port,
          secure: false,
          doSTARTTLS: false,
          auth: { user: "fixture", pass: "fixture" },
          logger: false,
          disableAutoIdle: true,
          qresync: true,
        }),
      ),
      request,
    );
  /** One packet with these lines. The server hangs up after a BYE. */
  const say = async (...lines: string[]) => {
    const socket = await idling.promise;
    socket.write(lines.map((line) => `${line}\r\n`).join(""));
    if (lines.some((line) => line.startsWith("* BYE"))) socket.end();
  };
  return { connect, say, stop: () => server.stop(true) };
};

describe("IMAP push listener on what a server says", () => {
  // The flag change ends each conversation: what the listener has not reported before it, it never reports.
  const END = "* 1 FETCH (UID 1 FLAGS (\\Seen))";
  const causesOf = async (server: ReturnType<typeof talkingServer>, packets: string[][]): Promise<string[]> => {
    const listener = await server.connect();
    try {
      for (const packet of packets) await server.say(...packet);
      await server.say(END);
      const causes: string[] = [];
      for await (const hint of listener.hints) {
        const cause = hint.type === "folder_changed" ? hint.cause : hint.type;
        if (cause === "flags") break;
        causes.push(cause);
      }
      return causes;
    } finally {
      await listener.close();
      server.stop();
    }
  };

  // The folder holds 8 messages when the listener opens it.
  test.each<[name: string, says: string[], reports: string[]]>([
    ["one leaves, one arrives", ["* VANISHED 9", "* 8 EXISTS"], ["vanished", "exists"]],
    ["one arrives, one leaves, one arrives", ["* 9 EXISTS", "* VANISHED 9", "* 9 EXISTS"], ["exists", "vanished", "exists"]],
    [
      "a list with a range leaves, as many arrive",
      ["* VANISHED 3,5:7", "* 8 EXISTS"],
      ["vanished", "vanished", "vanished", "vanished", "exists"],
    ],
    ["each message of a range counts once", ["* VANISHED 5:7", "* 5 EXISTS", "* 6 EXISTS"], ["vanished", "vanished", "vanished", "exists"]],
    [
      "messages that left earlier do not count",
      ["* VANISHED (EARLIER) 1:3", "* 8 EXISTS", "* 9 EXISTS"],
      ["vanished", "vanished", "vanished", "exists"],
    ],
    ["one message never counted reports once too often, not again", ["* VANISHED 99", "* 8 EXISTS", "* 8 EXISTS"], ["vanished", "exists"]],
    ["the last message leaves, one arrives", ["* 1 EXISTS", "* VANISHED 9", "* 0 EXISTS", "* 1 EXISTS"], ["exists", "vanished", "exists"]],
    [
      "the number stays at zero",
      ["* 1 EXISTS", "* VANISHED 7:9", "* 0 EXISTS", "* 1 EXISTS"],
      ["exists", "vanished", "vanished", "vanished", "exists"],
    ],
    ["the server closes the folder", ["* VANISHED 9", "* BYE mailbox was replaced"], ["vanished", "disconnected"]],
  ])("%s", async (_name, says, reports) => {
    // The same answers in one packet and each in a packet of its own.
    expect(await causesOf(talkingServer(), [says])).toEqual(reports);
    expect(
      await causesOf(
        talkingServer(),
        says.map((line) => [line]),
      ),
    ).toEqual(reports);
  });

  test("what left before the folder was opened does not lower its number", async () => {
    const opening = ["* 8 EXISTS", "* VANISHED (EARLIER) 1:3"];
    expect(await causesOf(talkingServer({ opening }), [["* 8 EXISTS", "* 9 EXISTS"]])).toEqual([
      "vanished",
      "vanished",
      "vanished",
      "exists",
    ]);
  });

  test("a server without QRESYNC counts each message once", async () => {
    const says = ["* 3 EXPUNGE", "* 7 EXISTS", "* 8 EXISTS"];
    expect(await causesOf(talkingServer({ qresync: false }), [says])).toEqual(["vanished", "exists"]);
  });
});
