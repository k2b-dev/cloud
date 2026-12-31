import { describe, expect, jest, test } from "bun:test";
import { PassThrough, Readable } from "node:stream";
import type { Socket } from "bun";
import { type FetchMessageObject, ImapFlow, type ListResponse } from "imapflow";
import nodemailer from "nodemailer";
import SMTPConnection from "nodemailer/lib/smtp-connection";
import type { ProviderConnectionInput } from "../../contracts";
import { isProviderTimeout, isTransientProviderFailure } from "../provider-errors";
import { EndpointPolicyError } from "./endpoint-policy";
import {
  assertProviderKeywordsSupported,
  assertSelectedMailbox,
  assertUidValidity,
  closeReusableImapSessions,
  connectSmtpConnection,
  countDraftUids,
  disposeImapClient,
  downloadSelectedSources,
  fetchRemoteMessageState,
  fetchSelectedMessageEnds,
  fetchSelectedSmallSources,
  fetchSelectedSourcePiece,
  folderStatusSnapshot,
  type ImapSession,
  imapSmtpConnector,
  listenOnImapSession,
  mapFetchedEnvelope,
  mapFolder,
  normalizeImapQuotaEvidence,
  parseEnvelopeHeaders,
  parseReferences,
  readFolderStatuses,
  renameImapFolder,
  runImapSession,
  selectUidBatch,
  trackImapSession,
  transportDiagnostic,
  withSharedImapSession,
} from "./imap-smtp";

describe("Provider transport diagnostics", () => {
  test("keep the provider's TLS explanation next to the category", () => {
    const reason = Object.assign(new Error("Hostname/IP does not match certificate's altnames: Host: mail.example.org"), {
      code: "ERR_TLS_CERT_ALTNAME_INVALID",
    });
    expect(transportDiagnostic({ status: "rejected", reason })).toEqual({
      status: "failed",
      category: "tls",
      message: "TLS verification failed: Hostname/IP does not match certificate's altnames: Host: mail.example.org",
    });
  });

  test("report a login the server refuses for now as unavailable, not as rejected credentials", () => {
    const reason = Object.assign(new Error("Command failed"), {
      authenticationFailed: true,
      serverResponseCode: "UNAVAILABLE",
      responseText: "Temporary authentication failure",
    });
    expect(transportDiagnostic({ status: "rejected", reason })).toEqual({
      status: "failed",
      category: "unavailable",
      message: "Server could not be reached: UNAVAILABLE Temporary authentication failure",
    });
  });

  test("redact the submitted password from an SMTP login failure", () => {
    const reason = Object.assign(new Error("Invalid login: 535 5.7.8 rejected s3cret-value"), { code: "EAUTH" });
    expect(transportDiagnostic({ status: "rejected", reason }, ["s3cret-value"]).message).toBe(
      "Authentication failed: Invalid login: 535 5.7.8 rejected [redacted]",
    );
  });

  test("a failed verification carries the IMAP and SMTP failures behind it", async () => {
    // Callers tell a provider that is down from one that rejects the account by these failures.
    const config: ProviderConnectionInput = {
      name: "Verification fixture",
      email: "verify@example.test",
      username: "verify@example.test",
      imap: { host: "127.0.0.1", port: 993, tlsMode: "implicit" },
      smtp: { host: "127.0.0.1", port: 587, tlsMode: "starttls" },
      secret: { kind: "password", password: "fixture" },
    };
    const error = await imapSmtpConnector.verify(config).then(
      () => null,
      (reason: unknown) => reason as { code?: unknown; failures?: unknown },
    );
    expect(error?.code).toBe("PROVIDER_TRANSPORT_VERIFICATION_FAILED");
    expect(error?.failures).toEqual([expect.any(EndpointPolicyError), expect.any(EndpointPolicyError)]);
  });
});

describe("IMAP client disposal", () => {
  test("does not close a connection ImapFlow already marked unusable", async () => {
    let closed = 0;
    await disposeImapClient({
      usable: false,
      logout: async () => {
        throw new Error("logout must not run");
      },
      close: () => {
        closed += 1;
      },
    });
    expect(closed).toBe(0);
  });

  test("closes a still-usable connection when logout fails", async () => {
    let closed = 0;
    await disposeImapClient({
      usable: true,
      logout: async () => {
        throw new Error("logout failed");
      },
      close: () => {
        closed += 1;
      },
    });
    expect(closed).toBe(1);
  });
});

describe("IMAP connection failures", () => {
  // Answers every command except `stalled`, like a provider that stops responding mid-session.
  const stallingServer = (stalled: string) =>
    Bun.listen({
      hostname: "127.0.0.1",
      port: 0,
      socket: {
        open: (socket) => {
          socket.write("* OK [CAPABILITY IMAP4rev1 AUTH=PLAIN] fixture ready\r\n");
        },
        data: (socket, data) => {
          for (const line of data.toString().split("\r\n").filter(Boolean)) {
            const [tag, command] = line.split(" ");
            if (command?.toUpperCase() !== stalled) socket.write(`${tag} OK done\r\n`);
          }
        },
      },
    });
  const sessionFor = (port: number) =>
    trackImapSession(
      new ImapFlow({
        host: "127.0.0.1",
        port,
        secure: false,
        doSTARTTLS: false,
        auth: { user: "fixture", pass: "fixture" },
        logger: false,
        disableAutoIdle: true,
        socketTimeout: 1_000,
      }),
    );

  test("rejects a command that never gets a reply instead of crashing the process", async () => {
    const server = stallingServer("SELECT");
    const session = sessionFor(server.port);
    try {
      // ImapFlow fails a command whose connection closed with NoConnection; mail commands classify that code as transport ambiguity.
      const rejected = await runImapSession(
        () => session,
        (client) => client.mailboxOpen("INBOX"),
      ).catch((error: unknown) => error);
      expect(rejected).toMatchObject({ code: "NoConnection", cause: { code: "ETIMEOUT" } });
      expect(session.failure()).toMatchObject({ code: "ETIMEOUT" });
      expect(session.client.usable).toBe(false);
      // The socket timeout behind it means the provider did not answer, which pauses the mailbox's provider work.
      expect(isProviderTimeout(rejected)).toBe(true);
    } finally {
      server.stop(true);
    }
  });

  test("names the socket timeout as the cause of a command that never gets a reply over a shared connection", async () => {
    const server = stallingServer("SELECT");
    const config: ProviderConnectionInput = {
      name: "Stalling fixture",
      email: "stalling@example.test",
      username: "stalling@example.test",
      imap: { host: "imap.example.test", port: 993, tlsMode: "implicit" },
      smtp: { host: "smtp.example.test", port: 587, tlsMode: "starttls" },
      secret: { kind: "password", password: "fixture" },
    };
    try {
      const rejected = await withSharedImapSession(
        config,
        async () => sessionFor(server.port),
        (session) => imapSmtpConnector.getMessageState(session, { folderPath: "INBOX", uidValidity: "10", uid: 7 }),
      ).catch((error: unknown) => error);
      expect(rejected).toMatchObject({ code: "NoConnection", cause: { code: "ETIMEOUT" } });
      expect(isProviderTimeout(rejected)).toBe(true);
    } finally {
      server.stop(true);
    }
  });

  test("rejects an operation that completed over a connection that failed", async () => {
    const server = stallingServer("NOOP");
    const session = sessionFor(server.port);
    try {
      await expect(
        runImapSession(
          () => session,
          (client) => client.noop(),
        ),
      ).rejects.toMatchObject({ code: "ETIMEOUT" });
      expect(session.client.usable).toBe(false);
    } finally {
      server.stop(true);
    }
  });

  describe("during LOGIN", () => {
    // Greets, answers CAPABILITY and ID, and leaves LOGIN unanswered; `onLogin` decides what happens next.
    const loginServer = (onLogin: (socket: Socket<undefined>) => void) =>
      Bun.listen({
        hostname: "127.0.0.1",
        port: 0,
        socket: {
          open: (socket) => {
            socket.write("* OK fixture ready\r\n");
          },
          data: (socket, data) => {
            for (const line of data.toString().split("\r\n").filter(Boolean)) {
              const [tag, command] = line.split(" ");
              switch (command?.toUpperCase()) {
                case "CAPABILITY":
                  socket.write(`* CAPABILITY IMAP4rev1 ID\r\n${tag} OK done\r\n`);
                  break;
                case "ID":
                  socket.write(`* ID NIL\r\n${tag} OK done\r\n`);
                  break;
                case "LOGIN":
                  onLogin(socket);
                  break;
                default:
                  socket.write(`${tag} OK done\r\n`);
              }
            }
          },
        },
      });

    // ImapFlow rejects connect() first and then fails the pending LOGIN with an 'error' event. Without a listener
    // that event throws inside ImapFlow and ends Mail as an unhandled rejection; bun test fails the test on one.
    // Waiting for the next macrotask lets the microtasks of the close, including that event, run first.
    const afterClose = () => new Promise<void>((resolve) => setImmediate(resolve));

    test("an aborted operation rejects without crashing the process", async () => {
      const controller = new AbortController();
      // The abort handler closes the client, like a lost sync lease while LOGIN is still unanswered.
      const server = loginServer(() => controller.abort());
      const session = sessionFor(server.port);
      let ran = false;
      try {
        const operation = runImapSession(
          () => session,
          async () => {
            ran = true;
          },
          controller.signal,
        );
        await expect(operation).rejects.toMatchObject({ code: "ClosedAfterConnectText" });
        await afterClose();
        expect(ran).toBe(false);
        expect(session.failure()).toMatchObject({ code: "NoConnection" });
        expect(session.client.usable).toBe(false);
      } finally {
        server.stop(true);
      }
    });

    test("a change listener rejects without crashing the process", async () => {
      // The provider drops the connection instead of answering LOGIN.
      const server = loginServer((socket) => socket.end());
      const session = sessionFor(server.port);
      try {
        await expect(
          listenOnImapSession(session, { folderPath: "INBOX", uidValidity: "1", highestModseq: null, maxPendingHints: 8 }),
        ).rejects.toMatchObject({ code: "ClosedAfterConnectText" });
        await afterClose();
        expect(session.failure()).toMatchObject({ code: "NoConnection" });
        expect(session.client.usable).toBe(false);
      } finally {
        server.stop(true);
      }
    });
  });

  test("are tracked on every ImapFlow client Mail creates", async () => {
    // The tests above drive trackImapSession directly; this keeps every production client on that path.
    const root = `${import.meta.dir}/../..`;
    const untracked: string[] = [];
    let tracked = 0;
    for await (const file of new Bun.Glob("**/*.{ts,tsx}").scan({ cwd: root })) {
      if (/\.test\.tsx?$/u.test(file)) continue;
      const source = await Bun.file(`${root}/${file}`).text();
      const created = source.match(/new ImapFlow\(/gu)?.length ?? 0;
      const wrapped = source.match(/trackImapSession\(\s*new ImapFlow\(/gu)?.length ?? 0;
      tracked += wrapped;
      if (created !== wrapped) untracked.push(file);
    }

    expect(tracked).toBeGreaterThan(0);
    expect(untracked).toEqual([]);
  });
});

describe("Shared IMAP sessions", () => {
  const MESSAGE_ID = "<shared-session@example.test>";
  type FolderName = "INBOX" | "Archive";
  type FolderState = { uids: number[]; uidNext: number; modseq: number };

  // INBOX (UIDVALIDITY 10) holds UID 7, Archive (UIDVALIDITY 20) starts empty. Answers what folder checks
  // and message actions send: LIST, STATUS, SELECT and EXAMINE, UID FETCH, UID SEARCH, and UID MOVE with
  // COPYUID. Like Dovecot, it shows a connection its open folder as it was when the connection opened or
  // last refreshed it, in STATUS and LIST with STATUS too, and shows every other folder as it is.
  // `dropAfter` ends the connection right after that command was answered; `onLogin` runs before LOGIN is
  // answered. The first `refusedLogins` logins are refused as by a server at its limit of connections.
  // `onNoop` answers NOOP in place of the server. With `listStatus`, LIST returns the status.
  const mailServer = (
    options: {
      dropAfter?: string;
      onLogin?: () => void;
      refusedLogins?: number;
      onNoop?: (socket: { write(data: string): number; end(): void }, tag: string) => void;
      listStatus?: boolean;
    } = {},
  ) => {
    const CAPABILITIES = `IMAP4rev1 MOVE UIDPLUS CONDSTORE${options.listStatus ? " LIST-STATUS" : ""}`;
    const stats = { connections: 0, logins: 0, logouts: 0, commands: [] as string[] };
    const server = Bun.listen<{ selected: FolderName | null; writable: boolean; view: FolderState }>({
      hostname: "127.0.0.1",
      port: 0,
      socket: {
        open: (socket) => {
          stats.connections += 1;
          socket.data = { selected: null, writable: false, view: structuredClone(folders.INBOX) };
          socket.write(`* OK [CAPABILITY ${CAPABILITIES}] fixture ready\r\n`);
        },
        data: (socket, data) => {
          const status = (name: FolderName): string => {
            const state = name === socket.data.selected ? socket.data.view : folders[name];
            return `* STATUS ${name} (MESSAGES ${state.uids.length} UIDNEXT ${state.uidNext} UIDVALIDITY ${name === "INBOX" ? 10 : 20} UNSEEN 0 HIGHESTMODSEQ ${state.modseq})\r\n`;
          };
          for (const line of data.toString().split("\r\n").filter(Boolean)) {
            const [tag, ...words] = line.split(" ");
            const command = (words[0] === "UID" ? `UID ${words[1]}` : (words[0] ?? "")).toUpperCase();
            const name = ((command === "LIST" ? words[2] : command === "STATUS" ? words[1] : words.at(-1)) ?? "").replaceAll('"', "");
            const folder = name === "Archive" ? "Archive" : "INBOX";
            const uids = socket.data.view.uids;
            stats.commands.push(command);
            if (command === "LOGIN") {
              stats.logins += 1;
              options.onLogin?.();
              if (stats.logins <= (options.refusedLogins ?? 0)) {
                socket.write(`${tag} NO [UNAVAILABLE] Maximum number of connections exceeded\r\n`);
                continue;
              }
              socket.write(`${tag} OK [CAPABILITY ${CAPABILITIES}] logged in\r\n`);
            } else if (command === "LIST") {
              // An empty name asks for the hierarchy delimiter only.
              const listed: FolderName[] = name === "*" ? ["INBOX", "Archive"] : [folder];
              const entries = listed.map((entry) => `* LIST () "/" ${entry}\r\n${line.includes("STATUS") ? status(entry) : ""}`);
              socket.write(`${name ? entries.join("") : '* LIST (\\Noselect) "/" ""\r\n'}${tag} OK done\r\n`);
            } else if (command === "STATUS") {
              socket.write(`${status(folder)}${tag} OK done\r\n`);
            } else if (command === "SELECT" || command === "EXAMINE") {
              const view = structuredClone(folders[folder]);
              socket.data = { selected: folder, writable: command === "SELECT", view };
              const access = command === "SELECT" ? "READ-WRITE" : "READ-ONLY";
              socket.write(
                `* FLAGS (\\Seen)\r\n* ${view.uids.length} EXISTS\r\n* OK [UIDVALIDITY ${folder === "INBOX" ? 10 : 20}] ok\r\n` +
                  `* OK [UIDNEXT ${view.uidNext}] ok\r\n* OK [HIGHESTMODSEQ ${view.modseq}] ok\r\n${tag} OK [${access}] done\r\n`,
              );
            } else if (command === "NOOP" && options.onNoop) {
              options.onNoop(socket, tag ?? "");
            } else if (command === "NOOP" && socket.data.selected) {
              const before = socket.data.view.uids;
              socket.data.view = structuredClone(folders[socket.data.selected]);
              const now = socket.data.view.uids;
              const gone = before
                .filter((uid) => !now.includes(uid))
                .map((uid, removed) => `* ${before.indexOf(uid) + 1 - removed} EXPUNGE\r\n`);
              socket.write(`${gone.join("")}* ${now.length} EXISTS\r\n* 1 FETCH (FLAGS (\\Seen))\r\n${tag} OK done\r\n`);
            } else if (command === "CLOSE") {
              // CLOSE removes what any program marked as deleted, unless the folder is open for reading only.
              const closed = socket.data.selected && socket.data.writable ? folders[socket.data.selected] : null;
              if (closed) closed.uids = closed.uids.filter((uid) => !markedDeleted.has(uid));
              socket.data.selected = null;
              socket.write(`${tag} OK done\r\n`);
            } else if (command === "UID FETCH") {
              const [low = 0, high = low] = (words[2] ?? "").split(":").map(Number);
              const found = uids.map((uid, index) =>
                uid >= low && uid <= high
                  ? `* ${index + 1} FETCH (UID ${uid} FLAGS () ENVELOPE (NIL "Shared" NIL NIL NIL NIL NIL NIL NIL "${MESSAGE_ID}"))\r\n`
                  : "",
              );
              socket.write(`${found.join("")}${tag} OK done\r\n`);
            } else if (command === "UID SEARCH") {
              socket.write(`* SEARCH ${uids.join(" ")}\r\n${tag} OK done\r\n`);
            } else if (command === "UID MOVE") {
              const uid = Number(words[2]);
              const seq = uids.indexOf(uid) + 1;
              uids.splice(seq - 1, 1);
              folders.INBOX.uids = folders.INBOX.uids.filter((kept) => kept !== uid);
              folders.Archive.uids.push(3);
              socket.write(`* OK [COPYUID 20 ${uid} 3] moved\r\n* ${seq} EXPUNGE\r\n${tag} OK done\r\n`);
            } else if (command === "LOGOUT") {
              stats.logouts += 1;
              socket.write(`* BYE\r\n${tag} OK done\r\n`);
              socket.end();
            } else {
              socket.write(`${tag} OK done\r\n`);
            }
            if (command === options.dropAfter) socket.end();
          }
        },
      },
    });
    const folders: Record<FolderName, FolderState> = {
      INBOX: { uids: [7], uidNext: 8, modseq: 1 },
      Archive: { uids: [], uidNext: 1, modseq: 1 },
    };
    const markedDeleted = new Set<number>();
    /** Changes another program makes. */
    const elsewhere = {
      deliver: (name: FolderName) => {
        folders[name].uids.push(folders[name].uidNext);
        folders[name].uidNext += 1;
        folders[name].modseq += 1;
      },
      markRead: (name: FolderName) => {
        folders[name].modseq += 1;
      },
      markDeleted: (name: FolderName, uid: number) => {
        markedDeleted.add(uid);
        folders[name].modseq += 1;
      },
      remove: (name: FolderName, uid: number) => {
        folders[name].uids = folders[name].uids.filter((kept) => kept !== uid);
        folders[name].modseq += 1;
      },
    };
    return { server, stats, folders, elsewhere };
  };

  const config: ProviderConnectionInput = {
    name: "Shared session fixture",
    email: "shared@example.test",
    username: "shared@example.test",
    imap: { host: "imap.example.test", port: 993, tlsMode: "implicit" },
    smtp: { host: "smtp.example.test", port: 587, tlsMode: "starttls" },
    secret: { kind: "password", password: "fixture" },
  };
  const sessionFor =
    (port: number, socketTimeout = 1_000, created: ImapSession[] = []) =>
    async () => {
      const session = trackImapSession(
        new ImapFlow({
          host: "127.0.0.1",
          port,
          secure: false,
          doSTARTTLS: false,
          auth: { user: "fixture", pass: "fixture" },
          logger: false,
          disableAutoIdle: true,
          socketTimeout,
        }),
      );
      created.push(session);
      return session;
    };
  const inboxMessage = { folderPath: "INBOX", uidValidity: "10", uid: 7 };
  const inboxSet = { folderPath: "INBOX", uidValidity: "10", uids: [7] };

  test("run the steps of a move over one connection and close it afterwards", async () => {
    const { server, stats } = mailServer();
    try {
      const steps = await withSharedImapSession(config, sessionFor(server.port), async (session) => {
        const identity = await imapSmtpConnector.getMessageState(session, inboxMessage);
        const baseline = await imapSmtpConnector.findMessageById(session, "Archive", MESSAGE_ID);
        await imapSmtpConnector.getMessageState(session, inboxMessage);
        const moved = await imapSmtpConnector.moveMessages(session, inboxSet, "Archive");
        const source = await imapSmtpConnector.getMessageState(session, inboxMessage);
        return { identity: identity.messageId, baseline, moved, sourceExists: source.exists };
      });
      expect(steps).toEqual({
        identity: MESSAGE_ID,
        baseline: [],
        moved: { completed: true, destinationUidValidity: "20", destinationUids: new Map([[7, 3]]) },
        sourceExists: false,
      });
      expect({ connections: stats.connections, logins: stats.logins, logouts: stats.logouts }).toEqual({
        connections: 1,
        logins: 1,
        logouts: 1,
      });
    } finally {
      server.stop(true);
    }
  });

  test("open a new connection for a step after the provider closed the connection", async () => {
    const { server, stats } = mailServer({ dropAfter: "UID MOVE" });
    const created: ImapSession[] = [];
    try {
      const sourceExists = await withSharedImapSession(config, sessionFor(server.port, 1_000, created), async (session) => {
        await imapSmtpConnector.getMessageState(session, inboxMessage);
        await imapSmtpConnector.moveMessages(session, inboxSet, "Archive");
        // The runtime checks its lease between the steps; by then the close has arrived.
        const client = created[0]!.client;
        if (client.usable) await new Promise((resolve) => client.once("close", resolve));
        // The source check runs as it would on its own connection and proves the move in the same run.
        return (await imapSmtpConnector.getMessageState(session, inboxMessage)).exists;
      });
      expect(sourceExists).toBe(false);
      expect({ connections: stats.connections, logins: stats.logins }).toEqual({ connections: 2, logins: 2 });
      expect(stats.commands.filter((command) => command === "UID MOVE")).toHaveLength(1);
    } finally {
      server.stop(true);
    }
  });

  test("open a new connection when the idle connection timed out between two steps", async () => {
    const { server, stats } = mailServer();
    const created: ImapSession[] = [];
    try {
      const sourceExists = await withSharedImapSession(config, sessionFor(server.port, 200, created), async (session) => {
        await imapSmtpConnector.getMessageState(session, inboxMessage);
        // The caller works elsewhere, such as on database row locks, until the socket timeout ends the connection.
        const client = created[0]!.client;
        await new Promise((resolve) => client.once("error", resolve));
        return (await imapSmtpConnector.getMessageState(session, inboxMessage)).exists;
      });
      expect(sourceExists).toBe(true);
      expect(created[0]!.failure()).toMatchObject({ code: "ETIMEOUT" });
      expect(stats.connections).toBe(2);
    } finally {
      server.stop(true);
    }
  });

  test("run no operation whose signal aborted while the shared connection was connecting", async () => {
    const controller = new AbortController();
    const { server, stats } = mailServer({ onLogin: () => controller.abort() });
    try {
      const run = withSharedImapSession(config, sessionFor(server.port), (session) =>
        imapSmtpConnector.findMessageById(session, "Archive", MESSAGE_ID, controller.signal),
      );
      await expect(run).rejects.toMatchObject({ code: "ClosedAfterConnectText" });
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(stats.commands).not.toContain("EXAMINE");
      expect(stats.commands).not.toContain("UID SEARCH");
    } finally {
      server.stop(true);
    }
  });

  test("a signal that aborted before the connection existed ends it at once", async () => {
    const controller = new AbortController();
    // Accepts the connection and says nothing, so only a close ends the login.
    const server = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
    try {
      const run = withSharedImapSession(
        config,
        async () => {
          controller.abort(new Error("too late"));
          return sessionFor(server.port)();
        },
        (session) => imapSmtpConnector.getFolderStatus(session, "INBOX", controller.signal),
      );
      const started = performance.now();
      await expect(run).rejects.toThrow("too late");
      expect(performance.now() - started).toBeLessThan(1_000);
    } finally {
      server.stop(true);
    }
  });

  test("a kept connection serves the next session with the same key, once", async () => {
    const { server, stats } = mailServer();
    try {
      const check = (key: string) =>
        withSharedImapSession(
          config,
          sessionFor(server.port, 5_000),
          (session) => imapSmtpConnector.getMessageState(session, inboxMessage),
          {
            reuseKey: key,
          },
        );
      // Three folder checks of one account in a minute log in once; another account logs in itself.
      await check("account:1");
      await check("account:1");
      await check("account:1");
      expect({ connections: stats.connections, logins: stats.logins, logouts: stats.logouts }).toEqual({
        connections: 1,
        logins: 1,
        logouts: 0,
      });
      await check("account:2");
      expect(stats.logins).toBe(2);

      // A session that fails gives its connection up instead of keeping it.
      await expect(
        withSharedImapSession(
          config,
          sessionFor(server.port, 5_000),
          async (session) => {
            await imapSmtpConnector.getMessageState(session, inboxMessage);
            throw new Error("database failure");
          },
          { reuseKey: "account:1" },
        ),
      ).rejects.toThrow("database failure");
      await check("account:1");
      expect(stats.logins).toBe(3);
    } finally {
      await closeReusableImapSessions();
      server.stop(true);
    }
    expect(stats.logouts).toBe(stats.logins);
  });

  test("a login refused beside a look is tried again until the look is over, but the look itself leaves it", async () => {
    const check = async (refusedLogins: number, look: boolean) => {
      const { server, stats } = mailServer({ refusedLogins });
      const created: ImapSession[] = [];
      try {
        const outcome = await withSharedImapSession(
          config,
          sessionFor(server.port, 5_000, created),
          (session) => imapSmtpConnector.getMessageState(session, inboxMessage),
          { reuseKey: "account:refused", look },
        ).catch((error: unknown) => error);
        // Every refused client is gone, and only a session that is no look keeps its connection.
        expect(created.filter((session) => session.client.usable)).toHaveLength(!look && refusedLogins < 3 ? 1 : 0);
        return { outcome, logins: stats.logins };
      } finally {
        await closeReusableImapSessions();
        server.stop(true);
      }
    };
    expect(await check(2, false)).toMatchObject({ outcome: { exists: true }, logins: 3 });
    expect(await check(3, false)).toMatchObject({ outcome: { serverResponseCode: "UNAVAILABLE" }, logins: 3 });
    expect(await check(1, true)).toMatchObject({ outcome: { serverResponseCode: "UNAVAILABLE" }, logins: 1 });
    expect(await check(0, true)).toMatchObject({ outcome: { exists: true }, logins: 1 });
  });

  test("a server that says goodbye instead of a greeting, as at its limit of connections, is asked again", async () => {
    let connections = 0;
    const server = Bun.listen({
      hostname: "127.0.0.1",
      port: 0,
      socket: {
        open: (socket) => {
          connections += 1;
          socket.write("* BYE Too many connections\r\n");
          socket.end();
        },
        data: () => undefined,
      },
    });
    try {
      await expect(
        withSharedImapSession(config, sessionFor(server.port), (session) => imapSmtpConnector.getMessageState(session, inboxMessage)),
      ).rejects.toMatchObject({ reason: "Too many connections" });
      expect(connections).toBe(3);
    } finally {
      server.stop(true);
    }
  });

  test("a session never waits for a kept connection, and keeps none when its caller declines", async () => {
    const { server, stats } = mailServer();
    try {
      const check = (key: string, keep?: () => Promise<boolean>) =>
        withSharedImapSession(
          config,
          sessionFor(server.port, 5_000),
          (session) => imapSmtpConnector.getMessageState(session, inboxMessage),
          {
            reuseKey: key,
            keep,
          },
        );
      // A check that knows other work waits for the account keeps no connection.
      await check("account:declined", async () => false);
      await check("account:declined");
      expect(stats.logins).toBe(2);

      // Two sessions of one account at once: the second opens its own connection instead of waiting.
      const release = Promise.withResolvers<void>();
      const first = withSharedImapSession(
        config,
        sessionFor(server.port, 5_000),
        async (session) => {
          await imapSmtpConnector.getMessageState(session, inboxMessage);
          await release.promise;
        },
        { reuseKey: "account:busy" },
      );
      await check("account:busy");
      expect(stats.logins).toBe(4);
      release.resolve();
      await first;
    } finally {
      await closeReusableImapSessions();
      server.stop(true);
    }
  });

  test("a kept connection that timed out is replaced by a new one", async () => {
    const { server, stats } = mailServer();
    const created: ImapSession[] = [];
    try {
      const check = () =>
        withSharedImapSession(
          config,
          sessionFor(server.port, 200, created),
          (session) => imapSmtpConnector.getMessageState(session, inboxMessage),
          {
            reuseKey: "account:timeout",
          },
        );
      await check();
      await new Promise((resolve) => created[0]!.client.once("error", resolve));
      expect((await check()).exists).toBe(true);
      expect(stats.connections).toBe(2);
    } finally {
      await closeReusableImapSessions();
      server.stop(true);
    }
  });

  describe("a folder that is still open on a used connection", () => {
    const status = (messages: number, uidNext: number, highestModseq: string) => ({ uidValidity: "10", uidNext, highestModseq, messages });
    /** One folder check of an account: `check` runs over the connection the last check kept. */
    const checksOver = (port: number, created: ImapSession[] = []) => {
      const check = <T>(fn: (session: ProviderConnectionInput) => Promise<T>) =>
        withSharedImapSession(config, sessionFor(port, 60_000, created), fn, { reuseKey: "account:open-folder" });
      /** Reads a message, which leaves its folder open, for writing as commands do. */
      const readMessage = (session: ProviderConnectionInput) => imapSmtpConnector.getMessageState(session, inboxMessage);
      return { check, readMessage };
    };
    const inboxStatus = (session: ProviderConnectionInput) => imapSmtpConnector.getFolderStatus(session, "INBOX");

    test("shows the next check what changed since", async () => {
      const { server, stats, elsewhere } = mailServer();
      const { check, readMessage } = checksOver(server.port);
      const read = (session: ProviderConnectionInput) => readMessage(session).then(() => inboxStatus(session));
      try {
        expect(await check(read)).toEqual(status(1, 8, "1"));
        elsewhere.deliver("INBOX");
        expect(await check(inboxStatus)).toEqual(status(2, 9, "2"));
        elsewhere.deliver("INBOX");
        expect(await check(inboxStatus)).toEqual(status(3, 10, "3"));
        elsewhere.markRead("INBOX");
        expect(await check(inboxStatus)).toEqual(status(3, 10, "4"));
        elsewhere.remove("INBOX", 7);
        expect(await check(inboxStatus)).toEqual(status(2, 10, "5"));
        // A check that starts with the messages instead of the status sees the same.
        elsewhere.deliver("INBOX");
        const window = await check((session) => imapSmtpConnector.fetchUidWindow(session, "INBOX", "10", 1, 20));
        expect(window.map((entry) => entry.uid)).toEqual([8, 9, 10]);
        expect(stats.logins).toBe(1);
      } finally {
        await closeReusableImapSessions();
        server.stop(true);
      }
    });

    test.each([{ listStatus: true }, { listStatus: false }])("shows it to a look at every folder: %j", async (options) => {
      const { server, stats, elsewhere } = mailServer(options);
      const { check, readMessage } = checksOver(server.port);
      try {
        await check(readMessage);
        elsewhere.deliver("INBOX");
        elsewhere.deliver("Archive");
        const folders = await check((session) => imapSmtpConnector.discoverFolders(session));
        expect(folders.map(({ path, uidNext, highestModseq }) => ({ path, uidNext, highestModseq }))).toEqual([
          { path: "INBOX", uidNext: "9", highestModseq: "2" },
          { path: "Archive", uidNext: "2", highestModseq: "2" },
        ]);
        expect(stats.logins).toBe(1);
      } finally {
        await closeReusableImapSessions();
        server.stop(true);
      }
    });

    // A look asks for the status of all folders at once. It must never take the old answer for the open one.
    describe("and a look asks for many folders", () => {
      const asked = ["INBOX", "Archive"];
      const look = <T>(port: number, fn: (session: ProviderConnectionInput) => Promise<T>) =>
        withSharedImapSession(config, sessionFor(port, 60_000), fn, { reuseKey: "account:open-folder", look: true });
      const statuses = (session: ProviderConnectionInput, paths = asked) =>
        imapSmtpConnector.getFolderStatuses(session, paths).then((found) => Object.fromEntries(found));
      const archive = (messages: number, uidNext: number, highestModseq: string) => ({
        ...status(messages, uidNext, highestModseq),
        uidValidity: "20",
      });
      const count = (commands: string[], name: string) => commands.filter((command) => command === name).length;

      test("shows it over a kept connection, after one refresh", async () => {
        const { server, stats, elsewhere } = mailServer({ listStatus: true });
        const { check, readMessage } = checksOver(server.port);
        try {
          await check(readMessage);
          elsewhere.deliver("INBOX");
          elsewhere.deliver("Archive");
          expect(await look(server.port, statuses)).toEqual({ INBOX: status(2, 9, "2"), Archive: archive(1, 2, "2") });
          expect({ logins: stats.logins, refreshes: count(stats.commands, "NOOP") }).toEqual({ logins: 1, refreshes: 1 });
        } finally {
          await closeReusableImapSessions();
          server.stop(true);
        }
      });

      test("shows it after the same session read a folder", async () => {
        const { server, stats, elsewhere } = mailServer({ listStatus: true });
        const { check, readMessage } = checksOver(server.port);
        try {
          await check(readMessage);
          const found = await look(server.port, async (session) => {
            await readMessage(session);
            elsewhere.markRead("INBOX");
            return statuses(session);
          });
          expect(found).toEqual({ INBOX: status(1, 8, "2"), Archive: archive(0, 1, "1") });
          expect(stats.logins).toBe(1);
        } finally {
          await closeReusableImapSessions();
          server.stop(true);
        }
      });

      test("refreshes nothing when it does not ask for the open folder", async () => {
        const { server, stats, elsewhere } = mailServer({ listStatus: true });
        const { check, readMessage } = checksOver(server.port);
        try {
          await check(readMessage);
          elsewhere.deliver("Archive");
          expect(await look(server.port, (session) => statuses(session, ["Archive"]))).toEqual({ Archive: archive(1, 2, "2") });
          expect(count(stats.commands, "NOOP")).toBe(0);
        } finally {
          await closeReusableImapSessions();
          server.stop(true);
        }
      });

      test("shows it over a new connection when the refresh fails", async () => {
        const { server, stats, elsewhere } = mailServer({ listStatus: true, onNoop: (socket) => socket.end() });
        const { check, readMessage } = checksOver(server.port);
        try {
          await check(readMessage);
          elsewhere.deliver("INBOX");
          expect(await look(server.port, statuses)).toEqual({ INBOX: status(2, 9, "2"), Archive: archive(0, 1, "1") });
          expect(stats.logins).toBe(2);
        } finally {
          await closeReusableImapSessions();
          server.stop(true);
        }
      });
    });

    test("shows a second status in the same session what changed since", async () => {
      const { server, stats, elsewhere } = mailServer();
      try {
        const statuses = await withSharedImapSession(config, sessionFor(server.port), async (session) => {
          const first = await inboxStatus(session);
          await imapSmtpConnector.getMessageState(session, inboxMessage);
          elsewhere.deliver("INBOX");
          return [first, await inboxStatus(session)];
        });
        expect(statuses).toEqual([status(1, 8, "1"), status(2, 9, "2")]);
        expect(stats.logins).toBe(1);
      } finally {
        server.stop(true);
      }
    });

    test("costs one command, and none when nothing old could be read", async () => {
      const { server, stats, elsewhere } = mailServer();
      const { check, readMessage } = checksOver(server.port);
      const refreshes = () => stats.commands.filter((command) => command === "NOOP").length;
      try {
        // Nothing was kept, and then no folder is open on the kept connection.
        await check(inboxStatus);
        await check(async (session) => {
          await inboxStatus(session);
          await readMessage(session);
          await readMessage(session);
        });
        expect(refreshes()).toBe(0);
        // The status of another folder is current without a refresh of the open one, which still waits for it.
        elsewhere.deliver("Archive");
        elsewhere.deliver("INBOX");
        const archive = await check((session) => imapSmtpConnector.getFolderStatus(session, "Archive"));
        expect(archive).toEqual({ uidValidity: "20", uidNext: 2, highestModseq: "2", messages: 1 });
        expect(refreshes()).toBe(0);
        // The server writes the Inbox as INBOX whatever a caller calls it.
        expect(await check((session) => imapSmtpConnector.getFolderStatus(session, "Inbox"))).toEqual(status(2, 9, "2"));
        expect(refreshes()).toBe(1);
        expect(stats.logins).toBe(1);
      } finally {
        await closeReusableImapSessions();
        server.stop(true);
      }
    });

    test("keeps a message that another program marked as deleted", async () => {
      const { server, stats, folders, elsewhere } = mailServer();
      const { check, readMessage } = checksOver(server.port);
      try {
        await check(readMessage);
        elsewhere.markDeleted("INBOX", 7);
        expect(await check(inboxStatus)).toEqual(status(1, 8, "2"));
        await check(readMessage);
        await closeReusableImapSessions();
        expect(folders.INBOX.uids).toEqual([7]);
        expect(stats.commands).not.toContain("CLOSE");
        expect(stats.commands).not.toContain("EXPUNGE");
      } finally {
        await closeReusableImapSessions();
        server.stop(true);
      }
    });

    test.each([
      ["was closed by the server", (socket: { end(): void }) => socket.end()],
      ["refuses the refresh", (socket: { write(data: string): number }, tag: string) => void socket.write(`${tag} NO folder is gone\r\n`)],
    ] as const)("goes on with a new connection when the kept one %s", async (_name, onNoop) => {
      const { server, stats, elsewhere } = mailServer({ onNoop });
      const created: ImapSession[] = [];
      const { check, readMessage } = checksOver(server.port, created);
      try {
        await check(readMessage);
        elsewhere.deliver("INBOX");
        expect(await check(inboxStatus)).toEqual(status(2, 9, "2"));
        expect(stats.logins).toBe(2);
        expect(created[0]!.client.usable).toBe(false);
      } finally {
        await closeReusableImapSessions();
        server.stop(true);
      }
    });

    test("goes on with a new connection when the kept one does not answer within 5 seconds", async () => {
      const asked = Promise.withResolvers<void>();
      const { server, stats, elsewhere } = mailServer({ onNoop: () => asked.resolve() });
      const { check, readMessage } = checksOver(server.port);
      try {
        await check(readMessage);
        elsewhere.deliver("INBOX");
        jest.useFakeTimers();
        const checked = check(inboxStatus);
        await Promise.race([asked.promise, checked]);
        jest.advanceTimersByTime(4_999);
        expect(stats.logins).toBe(1);
        jest.advanceTimersByTime(1);
        jest.useRealTimers();
        expect(await checked).toEqual(status(2, 9, "2"));
        expect(stats.logins).toBe(2);
      } finally {
        jest.useRealTimers();
        await closeReusableImapSessions();
        server.stop(true);
      }
    });

    test("opens no new connection when the check is aborted during the refresh", async () => {
      const controller = new AbortController();
      const reason = new Error("the lease is lost");
      const { server, stats } = mailServer({ onNoop: () => controller.abort(reason) });
      const { check, readMessage } = checksOver(server.port);
      try {
        await check(readMessage);
        await expect(check((session) => imapSmtpConnector.getFolderStatus(session, "INBOX", controller.signal))).rejects.toBe(reason);
        expect(stats.logins).toBe(1);
      } finally {
        await closeReusableImapSessions();
        server.stop(true);
      }
    });
  });

  test("open no connection when no step reaches the provider", async () => {
    let created = 0;
    const result = await withSharedImapSession(
      config,
      async () => {
        created += 1;
        throw new Error("no connection may open");
      },
      async () => "decided without the provider",
    );
    expect(result).toBe("decided without the provider");
    expect(created).toBe(0);
  });

  test("leave a caller's own configuration on separate connections", async () => {
    const { server, stats } = mailServer();
    // A loopback provider address passes the shared fixture session but not the endpoint policy of a connection of its own.
    const own: ProviderConnectionInput = { ...config, imap: { host: "127.0.0.1", port: server.port, tlsMode: "implicit" } };
    try {
      await withSharedImapSession(own, sessionFor(server.port), async (session) => {
        expect(session).not.toBe(own);
        expect(session).toEqual(own);
        await imapSmtpConnector.getMessageState(session, inboxMessage);
        await expect(imapSmtpConnector.getMessageState(own, inboxMessage)).rejects.toThrow("non-public address");
      });
      expect(stats.connections).toBe(1);
    } finally {
      server.stop(true);
    }
  });
});

describe("IMAP reads under throttling", () => {
  const config: ProviderConnectionInput = {
    name: "Throttling fixture",
    email: "throttle@example.test",
    username: "throttle@example.test",
    imap: { host: "imap.example.test", port: 993, tlsMode: "implicit" },
    smtp: { host: "smtp.example.test", port: 587, tlsMode: "starttls" },
    secret: { kind: "password", password: "fixture" },
  };
  const target = { folderPath: "INBOX", uidValidity: "10", uid: 7 };
  const request = { folderPath: "INBOX", folderStableKey: "inbox", uidValidity: "10", lowUid: 1, highUid: 9, limit: 10 };
  const sourceRequest = (uid: number) => ({ key: `message-${uid}`, uidValidity: "10", uid });
  const messageId = "<throttle@example.test>";
  const messageIdFor = (uid: number) => (uid === 7 ? messageId : `<other-${uid}@example.test>`);
  const reads: Array<[string, (session: ProviderConnectionInput) => Promise<unknown>]> = [
    ["getMessageState", (session) => imapSmtpConnector.getMessageState(session, target)],
    ["getMessageStates", (session) => imapSmtpConnector.getMessageStates(session, { ...target, uids: [7] })],
    ["findMessageById", (session) => imapSmtpConnector.findMessageById(session, "INBOX", messageId)],
    ["downloadSourceBatch", (session) => imapSmtpConnector.downloadSourceBatch(session, "INBOX", [sourceRequest(7)], async () => {})],
    ["fetchEnvelopeBatch", (session) => imapSmtpConnector.fetchEnvelopeBatch(session, { ...request, uids: [7] })],
    ["fetchUidWindow", (session) => imapSmtpConnector.fetchUidWindow(session, "INBOX", "10", 1, 9)],
  ];
  const serverFor = (options: {
    throttleFetch: boolean;
    throttleFetches?: number;
    throttleFetchWindows?: Array<[number, number]>;
    throttleSearch?: boolean;
    changedUids?: number[];
    partialFlags?: boolean;
    uids?: readonly number[];
    phantoms?: number[];
  }) => {
    const uids = options.uids ?? [7];
    let fetches = 0;
    const commands: string[] = [];
    const matches = (set: string, uid: number): boolean =>
      set.split(",").some((part) => {
        const [low, high] = part.split(":").map(Number);
        return uid >= low! && uid <= (high ?? low!);
      });
    const server = Bun.listen<{ buffer: string }>({
      hostname: "127.0.0.1",
      port: 0,
      socket: {
        open(socket) {
          socket.data = { buffer: "" };
          socket.write("* OK [CAPABILITY IMAP4rev1 ENABLE CONDSTORE] fixture ready\r\n");
        },
        data(socket, data) {
          socket.data.buffer += data.toString();
          while (true) {
            const end = socket.data.buffer.indexOf("\r\n");
            if (end === -1) break;
            const line = socket.data.buffer.slice(0, end);
            socket.data.buffer = socket.data.buffer.slice(end + 2);
            const [tag, ...words] = line.split(" ");
            const command = (words[0] === "UID" ? `UID ${words[1]}` : words[0]) ?? "";
            commands.push(words.join(" "));
            const throttle = () => socket.write(`${tag} BAD Request is throttled. Suggested Backoff Time: 1 milliseconds\r\n`);
            if (command === "LOGIN") {
              socket.write(`${tag} OK [CAPABILITY IMAP4rev1 ENABLE CONDSTORE] logged in\r\n`);
            } else if (command === "ENABLE") {
              socket.write(`* ENABLED CONDSTORE\r\n${tag} OK done\r\n`);
            } else if (command === "LIST") {
              socket.write(`* LIST () "/" "INBOX"\r\n${tag} OK done\r\n`);
            } else if (command === "SELECT" || command === "EXAMINE") {
              // Keep EXISTS nonzero even when the requested UID was expunged, so ImapFlow sends FETCH.
              socket.write(
                `* FLAGS (\\Seen)\r\n* ${Math.max(1, uids.length)} EXISTS\r\n* OK [UIDVALIDITY 10] ok\r\n* OK [UIDNEXT 10] ok\r\n* OK [HIGHESTMODSEQ 20] ok\r\n${tag} OK [READ-WRITE] done\r\n`,
              );
            } else if (command === "UID FETCH") {
              fetches += 1;
              if (
                options.throttleFetch ||
                fetches <= (options.throttleFetches ?? 0) ||
                options.throttleFetchWindows?.some(([start, end]) => fetches >= start && fetches <= end)
              ) {
                throttle();
                continue;
              }
              for (const [index, uid] of uids.entries()) {
                if (!matches(words[2] ?? "", uid)) continue;
                if (line.includes("CHANGEDSINCE") && !(options.changedUids ?? uids).includes(uid)) continue;
                if (options.partialFlags && index > 0) continue;
                const source = `Message-ID: ${messageIdFor(uid)}\r\n\r\nBody ${uid}\r\n`;
                const body =
                  line.includes("BODY.PEEK[]") && !options.phantoms?.includes(uid)
                    ? ` BODY[]<0> {${Buffer.byteLength(source)}}\r\n${source}`
                    : "";
                socket.write(
                  `* ${index + 1} FETCH (UID ${uid} FLAGS () RFC822.SIZE ${Buffer.byteLength(source)} ENVELOPE (NIL "Throttle" NIL NIL NIL NIL NIL NIL NIL "${messageIdFor(uid)}")${body})\r\n`,
                );
              }
              socket.write(`${tag} OK done\r\n`);
            } else if (command === "UID SEARCH") {
              if (options.throttleSearch) {
                throttle();
                continue;
              }
              const found = line.includes("HEADER")
                ? uids.filter((uid) => messageIdFor(uid) === messageId)
                : uids
                    .filter((uid) => matches(/\bUID ([\d:,]+)/.exec(words.slice(2).join(" "))?.[1] ?? "", uid))
                    .filter((uid) => !line.includes("MODSEQ") || (options.changedUids ?? uids).includes(uid));
              socket.write(`* SEARCH ${found.join(" ")}\r\n${tag} OK done\r\n`);
            } else if (command === "LOGOUT") {
              socket.write(`* BYE\r\n${tag} OK done\r\n`);
              socket.end();
            } else {
              socket.write(`${tag} OK done\r\n`);
            }
          }
        },
      },
    });
    return { server, commands };
  };
  const sessionFor = (port: number) => async () => {
    const client = new ImapFlow({
      host: "127.0.0.1",
      port,
      secure: false,
      doSTARTTLS: false,
      auth: { user: "fixture", pass: "fixture" },
      logger: false,
      disableAutoIdle: true,
      socketTimeout: 2_000,
    });
    Object.assign(client, { throttleWait: async () => false });
    return trackImapSession(client);
  };

  test.each([
    { throttleFetch: true },
    { throttleFetch: true, throttleSearch: true },
    { throttleFetch: false, partialFlags: true, uids: [7, 9] },
  ])("flag windows reject unconfirmed changes: %j", async (options) => {
    const fixture = serverFor(options);
    try {
      await expect(
        withSharedImapSession(config, sessionFor(fixture.server.port), (session) =>
          imapSmtpConnector.fetchFlagChanges(session, "INBOX", "10", "10", 1, 9),
        ),
      ).rejects.toMatchObject({ code: "ETHROTTLE" });
    } finally {
      fixture.server.stop(true);
    }
  });

  test("flag windows accept confirmed empty and complete changes", async () => {
    for (const changedUids of [[], [7]]) {
      const fixture = serverFor({ throttleFetch: false, changedUids });
      try {
        const changes = await withSharedImapSession(config, sessionFor(fixture.server.port), (session) =>
          imapSmtpConnector.fetchFlagChanges(session, "INBOX", "10", "10", 1, 9),
        );
        expect(changes.map((change) => change.uid)).toEqual(changedUids);
        expect(fixture.commands.filter((command) => command.startsWith("UID SEARCH "))).toEqual(["UID SEARCH UID 1:9 MODSEQ 11"]);
      } finally {
        fixture.server.stop(true);
      }
    }
  });

  test.each(reads)("%s confirms an empty FETCH answer before it reports a message as gone", async (name, read) => {
    const fixture = serverFor({ throttleFetch: true });
    try {
      const result = withSharedImapSession(config, sessionFor(fixture.server.port), read);
      await expect(result).rejects.toMatchObject({ code: "ETHROTTLE", foundUids: [7] });
      await result.catch((error: unknown) => expect(isTransientProviderFailure(error)).toBe(true));
      // Downloads exhaust four FETCH attempts, then four more for the partial-source probe.
      expect(fixture.commands.filter((command) => command.startsWith("UID FETCH "))).toHaveLength(name === "downloadSourceBatch" ? 8 : 4);
      expect(fixture.commands.filter((command) => command.startsWith("UID SEARCH UID "))).toHaveLength(1);
    } finally {
      fixture.server.stop(true);
    }
  });

  test("downloadSourceBatch skips a source the provider lists but never delivers and streams the rest", async () => {
    const fixture = serverFor({ throttleFetch: false, uids: [7, 9], phantoms: [7] });
    const consumed: number[] = [];
    try {
      await withSharedImapSession(config, sessionFor(fixture.server.port), (session) =>
        imapSmtpConnector.downloadSourceBatch(session, "INBOX", [sourceRequest(7), sourceRequest(9)], async (source) => {
          for await (const _chunk of source.stream) {
            /* drain the real download */
          }
          consumed.push(source.uid);
        }),
      );
      expect(consumed).toEqual([9]);
      expect(fixture.commands.filter((command) => command.startsWith("UID FETCH "))).toHaveLength(3);
      expect(fixture.commands.some((command) => command.startsWith("UID FETCH 7 ") && command.includes("BODY.PEEK[]<0.1>"))).toBe(true);
      expect(fixture.commands.filter((command) => command.startsWith("UID SEARCH UID "))).toHaveLength(1);
    } finally {
      fixture.server.stop(true);
    }
  });

  test("downloadSourceBatch delivers the source when throttling ends after SEARCH", async () => {
    const fixture = serverFor({ throttleFetch: false, throttleFetches: 4 });
    const consumed: Array<{ uid: number; source: string }> = [];
    try {
      await withSharedImapSession(config, sessionFor(fixture.server.port), (session) =>
        imapSmtpConnector.downloadSourceBatch(session, "INBOX", [sourceRequest(7)], async (source) => {
          let body = "";
          for await (const chunk of source.stream) body += chunk;
          consumed.push({ uid: source.uid, source: body });
        }),
      );
      expect(consumed).toEqual([{ uid: 7, source: `Message-ID: ${messageId}\r\n\r\nBody 7\r\n` }]);
      expect(fixture.commands.filter((command) => command.startsWith("UID FETCH "))).toHaveLength(6);
      expect(fixture.commands.filter((command) => command.startsWith("UID SEARCH UID "))).toHaveLength(1);
    } finally {
      fixture.server.stop(true);
    }
  });

  test("downloadSourceBatch keeps the attempt when the provider throttles the retry after a successful probe", async () => {
    const fixture = serverFor({
      throttleFetch: false,
      throttleFetchWindows: [
        [1, 4],
        [6, 9],
      ],
    });
    const consumed: number[] = [];
    try {
      const result = withSharedImapSession(config, sessionFor(fixture.server.port), (session) =>
        imapSmtpConnector.downloadSourceBatch(session, "INBOX", [sourceRequest(7)], async (source) => {
          consumed.push(source.uid);
        }),
      );
      await expect(result).rejects.toMatchObject({ code: "ETHROTTLE", foundUids: [7] });
      await result.catch((error: unknown) => expect(isTransientProviderFailure(error)).toBe(true));
      expect(consumed).toEqual([]);
      expect(fixture.commands.filter((command) => command.startsWith("UID FETCH "))).toHaveLength(9);
      expect(fixture.commands.filter((command) => command.startsWith("UID SEARCH UID "))).toHaveLength(1);
    } finally {
      fixture.server.stop(true);
    }
  });

  test.each(reads)("%s refuses to infer absence when SEARCH is throttled too", async (_name, read) => {
    const fixture = serverFor({ throttleFetch: true, throttleSearch: true });
    try {
      const result = withSharedImapSession(config, sessionFor(fixture.server.port), read);
      await expect(result).rejects.toMatchObject({ code: "ETHROTTLE" });
      await result.catch((error: unknown) => expect(isTransientProviderFailure(error)).toBe(true));
    } finally {
      fixture.server.stop(true);
    }
  });

  test("envelope selection refuses a throttled SEARCH instead of choosing an empty batch", async () => {
    const fixture = serverFor({ throttleFetch: false, throttleSearch: true });
    try {
      await expect(
        withSharedImapSession(config, sessionFor(fixture.server.port), (session) => imapSmtpConnector.fetchEnvelopeBatch(session, request)),
      ).rejects.toMatchObject({ code: "ETHROTTLE" });
      expect(fixture.commands.filter((command) => command.startsWith("UID FETCH "))).toHaveLength(0);
    } finally {
      fixture.server.stop(true);
    }
  });

  test("confirmed absence keeps state, search, download and reconcile outcomes", async () => {
    const fixture = serverFor({ throttleFetch: false, uids: [9] });
    try {
      await withSharedImapSession(config, sessionFor(fixture.server.port), async (session) => {
        expect(await imapSmtpConnector.getMessageState(session, target)).toEqual({
          exists: false,
          flags: [],
          keywords: [],
          messageId: null,
          modseq: null,
        });
        expect(await imapSmtpConnector.getMessageStates(session, { ...target, uids: [7, 9] })).toEqual(
          new Map([[9, { exists: true, flags: [], keywords: [], messageId: messageIdFor(9), modseq: null }]]),
        );
        expect(await imapSmtpConnector.findMessageById(session, "INBOX", messageId)).toEqual([]);
        const envelopes = await imapSmtpConnector.fetchEnvelopeBatch(session, { ...request, uids: [7, 9] });
        expect(envelopes.messages.map((message) => message.remoteRef.uid)).toEqual(["9"]);
        const consumed: number[] = [];
        await imapSmtpConnector.downloadSourceBatch(session, "INBOX", [sourceRequest(7), sourceRequest(9)], async (source) => {
          for await (const _chunk of source.stream) {
            /* drain the real download */
          }
          consumed.push(source.uid);
        });
        expect(consumed).toEqual([9]);
        expect((await imapSmtpConnector.fetchUidWindow(session, "INBOX", "10", 1, 9)).map((entry) => entry.uid)).toEqual([9]);
      });
    } finally {
      fixture.server.stop(true);
    }
  });

  test.each(reads.filter(([name]) => ["getMessageState", "getMessageStates", "downloadSourceBatch"].includes(name)))(
    "%s issues no SEARCH when FETCH answers every requested UID",
    async (_name, read) => {
      const fixture = serverFor({ throttleFetch: false });
      try {
        await withSharedImapSession(config, sessionFor(fixture.server.port), read);
        expect(fixture.commands.filter((command) => command.startsWith("UID SEARCH "))).toHaveLength(0);
      } finally {
        fixture.server.stop(true);
      }
    },
  );
});

describe("IMAP source download interruption", () => {
  // Serves one 1 MiB source in the partial windows ImapFlow requests, like a real server.
  const source = Buffer.alloc(1024 * 1024, "x");
  const serve = (options: { throttleAfterFirst?: boolean; recoverProbe?: boolean; sizeExtra?: number } = {}) => {
    const sockets: Socket<{ buffer: string }>[] = [];
    let fetches = 0;
    const server = Bun.listen<{ buffer: string }>({
      hostname: "127.0.0.1",
      port: 0,
      socket: {
        open(socket) {
          socket.data = { buffer: "" };
          sockets.push(socket);
          socket.write("* OK [CAPABILITY IMAP4rev1] fixture ready\r\n");
        },
        data(socket, data) {
          socket.data.buffer += data.toString();
          while (true) {
            const end = socket.data.buffer.indexOf("\r\n");
            if (end === -1) break;
            const line = socket.data.buffer.slice(0, end);
            socket.data.buffer = socket.data.buffer.slice(end + 2);
            const [tag, ...words] = line.split(" ");
            const command = (words[0] === "UID" ? `UID ${words[1]}` : words[0]) ?? "";
            if (command === "LOGIN") {
              socket.write(`${tag} OK [CAPABILITY IMAP4rev1] logged in\r\n`);
            } else if (command === "SELECT" || command === "EXAMINE") {
              socket.write(
                `* FLAGS (\\Seen)\r\n* 1 EXISTS\r\n* OK [UIDVALIDITY 10] ok\r\n* OK [UIDNEXT 10] ok\r\n${tag} OK [READ-ONLY] done\r\n`,
              );
            } else if (command === "UID FETCH") {
              fetches += 1;
              const window = /BODY\.PEEK\[\]<(\d+)\.(\d+)>/.exec(line);
              const start = Number(window?.[1] ?? 0);
              if (options.throttleAfterFirst && start > 0 && (!options.recoverProbe || Number(window?.[2]) > 1)) {
                socket.write(`${tag} BAD Request is throttled. Suggested Backoff Time: 1 milliseconds\r\n`);
                continue;
              }
              const chunk = source.subarray(start, start + Number(window?.[2] ?? source.length));
              const size = line.includes("RFC822.SIZE") ? ` RFC822.SIZE ${source.length + (options.sizeExtra ?? 0)}` : "";
              socket.write(`* 1 FETCH (UID 7${size} BODY[]<${start}> {${chunk.length}}\r\n`);
              socket.write(chunk);
              socket.write(`)\r\n${tag} OK done\r\n`);
            } else if (command === "LOGOUT") {
              socket.write(`* BYE\r\n${tag} OK done\r\n`);
              socket.end();
            } else {
              socket.write(`${tag} OK done\r\n`);
            }
          }
        },
      },
    });
    return { server, sockets, fetches: () => fetches };
  };
  const connect = async (port: number) => {
    const client = new ImapFlow({
      host: "127.0.0.1",
      port,
      secure: false,
      doSTARTTLS: false,
      auth: { user: "fixture", pass: "fixture" },
      logger: false,
      disableAutoIdle: true,
      socketTimeout: 2_000,
    });
    Object.assign(client, { throttleWait: async () => false });
    client.on("error", () => undefined);
    await client.connect();
    const lock = await client.getMailboxLock("INBOX", { readOnly: true });
    return { client, lock };
  };
  const drain = async (stream: Readable): Promise<{ bytes: number; error: unknown }> => {
    let bytes = 0;
    try {
      for await (const chunk of stream) bytes += (chunk as Buffer).length;
      return { bytes, error: null };
    } catch (error) {
      return { bytes, error };
    }
  };

  test.each([false, true])("midstream throttling rejects EOF on a usable connection (probe recovers: %s)", async (recoverProbe) => {
    const fixture = serve({ throttleAfterFirst: true, recoverProbe });
    const { client, lock } = await connect(fixture.server.port);
    try {
      const results: Array<{ bytes: number; error: unknown }> = [];
      await downloadSelectedSources(client, [{ key: "message-7", uidValidity: "10", uid: 7 }], async (download) => {
        results.push(await drain(download.stream));
      });
      expect(client.usable).toBe(true);
      expect(results).toMatchObject([{ error: { code: "ETHROTTLE" } }]);
      expect(results[0]!.bytes).toBe(64 * 1024);
    } finally {
      lock.release();
      await client.logout().catch(() => undefined);
      fixture.server.stop(true);
    }
  });

  test("accepts an overstated size when an offset probe confirms source EOF", async () => {
    const fixture = serve({ sizeExtra: 1024 });
    const { client, lock } = await connect(fixture.server.port);
    try {
      const results: Array<{ bytes: number; error: unknown }> = [];
      await downloadSelectedSources(client, [{ key: "message-7", uidValidity: "10", uid: 7 }], async (download) => {
        results.push(await drain(download.stream));
      });
      expect(results).toEqual([{ bytes: source.length, error: null }]);
    } finally {
      lock.release();
      await client.logout().catch(() => undefined);
      fixture.server.stop(true);
    }
  });

  test("fails a real download that the connection loss cut short while the consumer waited", async () => {
    const fixture = serve();
    const { client, lock } = await connect(fixture.server.port);
    try {
      const results: Array<{ bytes: number; error: unknown }> = [];
      await downloadSelectedSources(client, [{ key: "message-7", uidValidity: "10", uid: 7 }], async (download) => {
        // The consumer waits (as hydration waits for memory) until ImapFlow pauses on backpressure.
        let seen = -1;
        while (seen !== fixture.fetches()) {
          seen = fixture.fetches();
          await Bun.sleep(50);
        }
        const closed = new Promise((resolve) => client.once("close", resolve));
        for (const socket of fixture.sockets) socket.end();
        await closed;
        results.push(await drain(download.stream));
      });
      // ImapFlow 2.0.7 ends the content stream without an error here; the source is incomplete.
      expect(results).toMatchObject([{ error: { code: "IMAP_CONNECTION_LOST" } }]);
      expect(results[0]!.bytes).toBeLessThan(source.length);
    } finally {
      lock.release();
      await client.logout().catch(() => undefined);
      fixture.server.stop(true);
    }
  });

  test("delivers the whole real download on a connection that stays usable", async () => {
    const fixture = serve();
    const { client, lock } = await connect(fixture.server.port);
    try {
      const results: Array<{ bytes: number; error: unknown }> = [];
      await downloadSelectedSources(client, [{ key: "message-7", uidValidity: "10", uid: 7 }], async (download) => {
        await Bun.sleep(100);
        results.push(await drain(download.stream));
      });
      expect(results).toEqual([{ bytes: source.length, error: null }]);
    } finally {
      lock.release();
      await client.logout().catch(() => undefined);
      fixture.server.stop(true);
    }
  });
});

describe("Parts and pieces of one large message", () => {
  type Query = { source?: { start: number; maxLength: number }; bodyParts?: { key: string; start: number; maxLength: number }[] };
  const mailbox = { path: "INBOX", uidValidity: 10n } as NonNullable<ImapFlow["mailbox"]>;
  const message = (value: Partial<FetchMessageObject>): FetchMessageObject => ({ seq: 1, uid: 7, ...value });
  /** Serves one message; `cut` is the most it returns for a piece, as a server under load may do. */
  const clientFor = (content: { source?: Buffer; parts?: Record<string, Buffer>; size?: number; cut?: number; listed?: boolean }) => {
    const queries: Query[] = [];
    const client = {
      mailbox,
      usable: true,
      queries,
      search: async () => (content.listed ? [7] : []),
      fetchOne: async (_uid: unknown, query: Query) => {
        queries.push(query);
        const found = (query.bodyParts ?? []).flatMap(({ key, start, maxLength }) => {
          const bytes = content.parts?.[key];
          return bytes ? [[key.toLowerCase(), bytes.subarray(start, start + maxLength)] as const] : [];
        });
        const parts = { headers: found.find(([key]) => key === "header")?.[1], bodyParts: new Map(found) };
        if (!query.source || !content.source) return found.length > 0 && message(parts);
        const { start, maxLength } = query.source;
        const bytes = content.source.subarray(start, start + Math.min(maxLength, maxLength > 1 ? (content.cut ?? maxLength) : maxLength));
        return message({ ...parts, size: content.size ?? content.source.length, source: bytes });
      },
    };
    return client;
  };
  /** Ten bytes of text behind a header of 14 bytes. */
  const whole = Buffer.from("Subject: x\r\n\r\n0123456789");
  const twoEnds = { parts: { HEADER: whole.subarray(0, 14), TEXT: whole.subarray(14) }, source: whole };
  const ends = { uidValidity: "10", uid: 7, beginningBytes: 4, endStart: 18, endBytes: 100 };

  test("both ends of a message come with one command", async () => {
    const client = clientFor(twoEnds);
    const fetched = await fetchSelectedMessageEnds(client, ends);
    expect([fetched?.beginning.toString(), fetched?.end.toString()]).toEqual(["Subject: x\r\n\r\n0123", "456789"]);
    expect(client.queries).toHaveLength(1);
  });

  test("a short end counts only when the message ends there", async () => {
    // The server announces more than it has, and confirms the end.
    const overstated = clientFor({ ...twoEnds, size: 50 });
    expect((await fetchSelectedMessageEnds(overstated, ends))?.end.toString()).toBe("456789");
    expect(overstated.queries).toHaveLength(2);
    expect(await fetchSelectedMessageEnds(clientFor({ ...twoEnds, cut: 3 }), ends)).toBeNull();
    // As many bytes as asked for are not the end, and the caller sees that.
    expect((await fetchSelectedMessageEnds(clientFor(twoEnds), { ...ends, endBytes: 3 }))?.end.toString()).toBe("456");
  });

  test("a missing answer or an oversized header gives no text", async () => {
    const { HEADER, TEXT } = twoEnds.parts;
    expect(await fetchSelectedMessageEnds(clientFor({ ...twoEnds, parts: { TEXT } }), ends)).toBeNull();
    expect(await fetchSelectedMessageEnds(clientFor({ ...twoEnds, parts: { HEADER } }), ends)).toBeNull();
    expect(await fetchSelectedMessageEnds(clientFor({ parts: twoEnds.parts }), ends)).toBeNull();
    expect(await fetchSelectedMessageEnds(clientFor({ ...twoEnds, parts: { HEADER: Buffer.alloc(300_000, "x"), TEXT } }), ends)).toBeNull();
  });

  const piece = (start: number, maxBytes: number) => ({ uidValidity: "10", uid: 7, start, maxBytes });
  test("reads a source piece by piece up to its end", async () => {
    const client = clientFor({ source: Buffer.from("0123456789") });
    expect((await fetchSelectedSourcePiece(client, piece(0, 6)))?.bytes.toString()).toBe("012345");
    expect((await fetchSelectedSourcePiece(client, piece(6, 6)))?.bytes.toString()).toBe("6789");
    expect((await fetchSelectedSourcePiece(client, piece(10, 6)))?.bytes.length).toBe(0);
    expect(client.queries).toHaveLength(3);
  });

  test("a piece the server cut short is an error, and a size that is too large is not", async () => {
    await expect(fetchSelectedSourcePiece(clientFor({ source: Buffer.from("0123456789"), cut: 3 }), piece(0, 6))).rejects.toThrow();
    const overstated = await fetchSelectedSourcePiece(clientFor({ source: Buffer.from("0123456789"), size: 50 }), piece(6, 6));
    expect(overstated?.bytes.toString()).toBe("6789");
  });

  test("a message counts as gone only when the server no longer lists it", async () => {
    expect(await fetchSelectedSourcePiece(clientFor({}), piece(0, 6))).toBeNull();
    await expect(fetchSelectedSourcePiece(clientFor({ listed: true }), piece(0, 6))).rejects.toThrow();
  });
});

describe("IMAP set moves", () => {
  type Folder = "INBOX" | "Archive";
  type Stored = { uid: number; deleted: boolean };

  const parseUidSet = (set: string): number[] =>
    set.split(",").flatMap((part) => {
      const [low, high] = part.split(":").map(Number);
      return Array.from({ length: (high ?? low!) - low! + 1 }, (_, index) => low! + index);
    });

  // INBOX (UIDVALIDITY 10) holds `inbox`, Archive (UIDVALIDITY 20) starts empty. `refuse` lists UIDs
  // the server cannot move or copy: UID MOVE moves the others and answers NO, UID COPY copies none.
  // `flaggedElsewhere` are INBOX messages another client already flagged \Deleted.
  const setServer = (options: { capabilities: string; inbox: number[]; refuse?: number[]; flaggedElsewhere?: number[] }) => {
    const refuse = new Set(options.refuse ?? []);
    const folders: Record<Folder, Stored[]> = {
      INBOX: options.inbox.map((uid) => ({ uid, deleted: options.flaggedElsewhere?.includes(uid) ?? false })),
      Archive: [],
    };
    const nextUid: Record<Folder, number> = { INBOX: Math.max(0, ...options.inbox) + 1, Archive: 1 };
    const uidplus = options.capabilities.includes("UIDPLUS");
    const commands: string[] = [];
    const sets: string[] = [];
    // Removes messages from the selected folder and answers each removal with its sequence number.
    const expunge = (folder: Folder, removed: Set<number>): string => {
      let responses = "";
      for (let index = folders[folder].length - 1; index >= 0; index -= 1) {
        if (removed.has(folders[folder][index]!.uid)) responses += `* ${index + 1} EXPUNGE\r\n`;
      }
      folders[folder] = folders[folder].filter((message) => !removed.has(message.uid));
      return responses;
    };
    const copy = (uids: number[]): { source: number[]; destination: number[] } => {
      const destination = uids.map(() => nextUid.Archive++);
      folders.Archive.push(...destination.map((uid) => ({ uid, deleted: false })));
      return { source: uids, destination };
    };
    const copyUid = (copied: { source: number[]; destination: number[] }): string =>
      uidplus && copied.source.length > 0 ? `[COPYUID 20 ${copied.source.join(",")} ${copied.destination.join(",")}] ` : "";
    const server = Bun.listen<{ selected: Folder }>({
      hostname: "127.0.0.1",
      port: 0,
      socket: {
        open: (socket) => {
          socket.data = { selected: "INBOX" };
          socket.write(`* OK [CAPABILITY ${options.capabilities}] fixture ready\r\n`);
        },
        data: (socket, data) => {
          for (const line of data.toString().split("\r\n").filter(Boolean)) {
            const [tag, ...words] = line.split(" ");
            const uidCommand = words[0]?.toUpperCase() === "UID";
            const command = (uidCommand ? `UID ${words[1]}` : (words[0] ?? "")).toUpperCase();
            const set = uidCommand ? (words[command === "UID SEARCH" ? 3 : 2] ?? "") : "";
            const name = (words.at(-1) ?? "").replaceAll('"', "");
            const selected = folders[socket.data.selected];
            commands.push(command);
            if (uidCommand) sets.push(set);
            const requested = uidCommand ? parseUidSet(set).filter((uid) => selected.some((message) => message.uid === uid)) : [];
            if (command === "LOGIN") {
              socket.write(`${tag} OK [CAPABILITY ${options.capabilities}] logged in\r\n`);
            } else if (command === "LIST") {
              socket.write(`* LIST () "/" ${name || '""'}\r\n${tag} OK done\r\n`);
            } else if (command === "SELECT" || command === "EXAMINE") {
              const folder: Folder = name === "Archive" ? "Archive" : "INBOX";
              socket.data.selected = folder;
              socket.write(
                `* FLAGS (\\Seen \\Deleted)\r\n* ${folders[folder].length} EXISTS\r\n* OK [UIDVALIDITY ${folder === "INBOX" ? 10 : 20}] ok\r\n` +
                  `* OK [UIDNEXT ${nextUid[folder]}] ok\r\n${tag} OK [READ-WRITE] done\r\n`,
              );
            } else if (command === "STATUS") {
              socket.write(
                `* STATUS Archive (MESSAGES ${folders.Archive.length} UIDNEXT ${nextUid.Archive} UIDVALIDITY 20)\r\n${tag} OK done\r\n`,
              );
            } else if (command === "UID FETCH") {
              let responses = "";
              for (const [index, message] of selected.entries()) {
                if (!requested.includes(message.uid)) continue;
                const flags = message.deleted ? "\\Deleted" : "";
                responses += `* ${index + 1} FETCH (UID ${message.uid} FLAGS (${flags}) ENVELOPE (NIL "Set" NIL NIL NIL NIL NIL NIL NIL "<set-${message.uid}@example.test>"))\r\n`;
              }
              socket.write(`${responses}${tag} OK done\r\n`);
            } else if (command === "UID SEARCH") {
              const matches = parseUidSet(words[3] ?? "").filter((uid) => selected.some((message) => message.uid === uid));
              socket.write(`* SEARCH ${matches.join(" ")}\r\n${tag} OK done\r\n`);
            } else if (command === "UID MOVE") {
              const copied = copy(requested.filter((uid) => !refuse.has(uid)));
              const moved = `${copyUid(copied) ? `* OK ${copyUid(copied)}moved\r\n` : ""}${expunge("INBOX", new Set(copied.source))}`;
              socket.write(
                `${moved}${tag} ${requested.some((uid) => refuse.has(uid)) ? "NO some messages could not be moved" : "OK done"}\r\n`,
              );
            } else if (command === "UID COPY") {
              // COPY copies every message or none.
              if (requested.some((uid) => refuse.has(uid))) socket.write(`${tag} NO copy failed\r\n`);
              else socket.write(`${tag} OK ${copyUid(copy(requested))}done\r\n`);
            } else if (command === "UID STORE") {
              for (const message of selected) if (requested.includes(message.uid)) message.deleted = true;
              socket.write(`${tag} OK done\r\n`);
            } else if (command === "UID EXPUNGE") {
              const removed = new Set(
                selected.filter((message) => message.deleted && requested.includes(message.uid)).map((message) => message.uid),
              );
              socket.write(`${expunge(socket.data.selected, removed)}${tag} OK done\r\n`);
            } else if (command === "EXPUNGE") {
              const removed = new Set(selected.filter((message) => message.deleted).map((message) => message.uid));
              socket.write(`${expunge(socket.data.selected, removed)}${tag} OK done\r\n`);
            } else if (command === "LOGOUT") {
              socket.write(`* BYE\r\n${tag} OK done\r\n`);
              socket.end();
            } else {
              socket.write(`${tag} OK done\r\n`);
            }
          }
        },
      },
    });
    const inboxUids = (): number[] => folders.INBOX.map((message) => message.uid);
    return { server, commands, sets, inboxUids, archived: () => folders.Archive.length };
  };

  const config: ProviderConnectionInput = {
    name: "Set move fixture",
    email: "set@example.test",
    username: "set@example.test",
    imap: { host: "imap.example.test", port: 993, tlsMode: "implicit" },
    smtp: { host: "smtp.example.test", port: 587, tlsMode: "starttls" },
    secret: { kind: "password", password: "fixture" },
  };
  const sessionFor = (port: number) => async () =>
    trackImapSession(
      new ImapFlow({
        host: "127.0.0.1",
        port,
        secure: false,
        doSTARTTLS: false,
        auth: { user: "fixture", pass: "fixture" },
        logger: false,
        disableAutoIdle: true,
        socketTimeout: 2_000,
      }),
    );
  const inboxSet = (uids: number[]) => ({ folderPath: "INBOX", uidValidity: "10", uids });
  const range = (low: number, high: number): number[] => Array.from({ length: high - low + 1 }, (_, index) => low + index);

  test("move 300 messages with one UID MOVE and map every one through COPYUID", async () => {
    const uids = [...range(1, 150), ...range(201, 350)];
    const fixture = setServer({ capabilities: "IMAP4rev1 MOVE UIDPLUS", inbox: uids });
    try {
      const result = await withSharedImapSession(config, sessionFor(fixture.server.port), async (session) => {
        const moved = await imapSmtpConnector.moveMessages(session, inboxSet([...uids].reverse()), "Archive");
        const remaining = await imapSmtpConnector.getMessageStates(session, inboxSet(uids));
        return { moved, remaining: remaining.size };
      });
      expect(result.moved.completed).toBe(true);
      expect(result.moved.destinationUidValidity).toBe("20");
      expect(result.moved.destinationUids.size).toBe(300);
      expect(result.moved.destinationUids.get(201)).toBe(151);
      expect(result.remaining).toBe(0);
      expect(fixture.commands.filter((command) => command === "UID MOVE")).toHaveLength(1);
      expect(fixture.sets[fixture.commands.filter((command) => command.startsWith("UID ")).indexOf("UID MOVE")]).toBe("1:150,201:350");
    } finally {
      fixture.server.stop(true);
    }
  });

  test("leave the messages a refused UID MOVE did not move in the source, where the check finds them", async () => {
    const fixture = setServer({ capabilities: "IMAP4rev1 MOVE UIDPLUS", inbox: range(1, 5), refuse: [3, 4] });
    try {
      const result = await withSharedImapSession(config, sessionFor(fixture.server.port), async (session) => {
        const moved = await imapSmtpConnector.moveMessages(session, inboxSet(range(1, 5)), "Archive");
        const remaining = await imapSmtpConnector.getMessageStates(session, inboxSet(range(1, 5)));
        return { completed: moved.completed, remaining: [...remaining.keys()] };
      });
      expect(result).toEqual({ completed: false, remaining: [3, 4] });
      expect(fixture.archived()).toBe(3);
    } finally {
      fixture.server.stop(true);
    }
  });

  test("without MOVE, copy, flag, and expunge exactly the moved messages", async () => {
    const fixture = setServer({ capabilities: "IMAP4rev1 UIDPLUS", inbox: [1, 2, 3, 9], flaggedElsewhere: [9] });
    try {
      const moved = await withSharedImapSession(config, sessionFor(fixture.server.port), (session) =>
        imapSmtpConnector.moveMessages(session, inboxSet([1, 2, 3]), "Archive"),
      );
      expect(moved).toEqual({
        completed: true,
        destinationUidValidity: "20",
        destinationUids: new Map([
          [1, 1],
          [2, 2],
          [3, 3],
        ]),
      });
      expect(fixture.commands.filter((command) => command.startsWith("UID ") || command === "EXPUNGE")).toEqual([
        "UID COPY",
        "UID STORE",
        "UID EXPUNGE",
      ]);
      // A message another client flagged for deletion stays: only UID EXPUNGE of the moved UIDs ran.
      expect(fixture.inboxUids()).toEqual([9]);
    } finally {
      fixture.server.stop(true);
    }
  });

  test("without MOVE, change nothing when the provider refuses the copy", async () => {
    const fixture = setServer({ capabilities: "IMAP4rev1 UIDPLUS", inbox: [1, 2, 3], refuse: [2] });
    try {
      const moved = await withSharedImapSession(config, sessionFor(fixture.server.port), (session) =>
        imapSmtpConnector.moveMessages(session, inboxSet([1, 2, 3]), "Archive"),
      );
      expect(moved.completed).toBe(false);
      expect(fixture.commands).not.toContain("UID STORE");
      expect(fixture.commands).not.toContain("UID EXPUNGE");
      expect(fixture.inboxUids()).toEqual([1, 2, 3]);
    } finally {
      fixture.server.stop(true);
    }
  });

  test("without MOVE and UIDPLUS, refuse before the provider changes anything", async () => {
    const fixture = setServer({ capabilities: "IMAP4rev1", inbox: [1, 2] });
    try {
      const move = withSharedImapSession(config, sessionFor(fixture.server.port), (session) =>
        imapSmtpConnector.moveMessages(session, inboxSet([1, 2]), "Archive"),
      );
      await expect(move).rejects.toMatchObject({ code: "SAFE_MOVE_UNSUPPORTED" });
      expect(fixture.commands).not.toContain("UID COPY");
      expect(fixture.inboxUids()).toEqual([1, 2]);
    } finally {
      fixture.server.stop(true);
    }
  });

  test("move without UIDPLUS and report no destination UIDs", async () => {
    const fixture = setServer({ capabilities: "IMAP4rev1 MOVE", inbox: [1, 2] });
    try {
      const moved = await withSharedImapSession(config, sessionFor(fixture.server.port), (session) =>
        imapSmtpConnector.moveMessages(session, inboxSet([1, 2]), "Archive"),
      );
      expect(moved).toEqual({ completed: true, destinationUidValidity: null, destinationUids: new Map() });
      expect(fixture.inboxUids()).toEqual([]);
    } finally {
      fixture.server.stop(true);
    }
  });

  test("read the state of a set with one UID FETCH and leave out UIDs the folder no longer has", async () => {
    const fixture = setServer({ capabilities: "IMAP4rev1 MOVE UIDPLUS", inbox: [1, 2, 5] });
    try {
      const states = await withSharedImapSession(config, sessionFor(fixture.server.port), (session) =>
        imapSmtpConnector.getMessageStates(session, inboxSet([1, 2, 3, 5])),
      );
      expect([...states.entries()].map(([uid, state]) => [uid, state.messageId])).toEqual([
        [1, "<set-1@example.test>"],
        [2, "<set-2@example.test>"],
        [5, "<set-5@example.test>"],
      ]);
      expect(fixture.commands.filter((command) => command === "UID FETCH")).toHaveLength(1);
      expect(fixture.sets).toEqual(["1:3,5", "3"]);
    } finally {
      fixture.server.stop(true);
    }
  });
});

describe("SMTP message transfer", () => {
  // Mail treats a send that failed with its message still unread as not transmitted at all.
  const sendRaw = async (port: number) => {
    const source = Readable.from([Buffer.from("Subject: Fixture\r\n\r\nBody\r\n")]);
    const transport = nodemailer.createTransport({
      host: "127.0.0.1",
      port,
      secure: false,
      ignoreTLS: true,
      connectionTimeout: 2_000,
      greetingTimeout: 2_000,
      socketTimeout: 2_000,
    });
    try {
      const error = await transport.sendMail({ raw: source, envelope: { from: "owner@example.test", to: ["customer@example.test"] } }).then(
        () => null,
        (failure: unknown) => failure,
      );
      return { error, unread: source.readableFlowing === null && !source.readableDidRead };
    } finally {
      transport.close();
    }
  };

  test("leaves the message unread when the server cannot be reached", async () => {
    // It drops every connection before the greeting and holds its number, so no other program can take the message.
    const gone = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { open: (socket) => void socket.end(), data: () => undefined } });
    try {
      const { error, unread } = await sendRaw(gone.port);
      expect(error).toMatchObject({ command: "CONN" });
      expect(unread).toBe(true);
    } finally {
      gone.stop(true);
    }
  });

  test("reads the message once the server takes it, even when the connection drops afterwards", async () => {
    const server = Bun.listen({
      hostname: "127.0.0.1",
      port: 0,
      socket: {
        open: (socket) => {
          socket.write("220 fixture ESMTP\r\n");
        },
        data: (socket, data) => {
          const text = data.toString();
          if (/^(EHLO|HELO)/iu.test(text)) socket.write("250 fixture\r\n");
          else if (/^(MAIL|RCPT)/iu.test(text)) socket.write("250 OK\r\n");
          else if (/^DATA/iu.test(text)) socket.write("354 Go ahead\r\n");
          // The message arrived; the connection drops before the server confirms it.
          else socket.end();
        },
      },
    });
    try {
      const { error, unread } = await sendRaw(server.port);
      expect(error).toMatchObject({ command: "CONN" });
      expect(unread).toBe(false);
    } finally {
      server.stop(true);
    }
  });
});

describe("IMAP provider keywords", () => {
  test("accepts arbitrary keywords when the provider advertises wildcard support", () => {
    expect(() => assertProviderKeywordsSupported(new Set(["\\Seen", "\\*"]), ["Cloud/Follow-up"])).not.toThrow();
  });

  test("accepts an explicitly advertised keyword", () => {
    expect(() => assertProviderKeywordsSupported(new Set(["\\Seen", "Approved"]), ["approved"])).not.toThrow();
  });

  test("fails clearly when a folder rejects custom keywords", () => {
    expect(() => assertProviderKeywordsSupported(new Set(["\\Seen", "\\Answered"]), ["Cloud/Follow-up"])).toThrow(
      "The provider does not allow custom keywords in this folder",
    );
  });
});

const sparseSearch = (uids: number[], probes: Array<[number, number]>) => async (lowUid: number, highUid: number) => {
  probes.push([lowUid, highUid]);
  return uids.filter((uid) => uid >= lowUid && uid <= highUid);
};

const listedFolder = (path: string, subscribed: boolean): ListResponse => ({
  path,
  pathAsListed: path,
  name: path,
  delimiter: "/",
  flags: new Set(),
  listed: true,
  subscribed,
  parent: [],
  parentPath: "",
});

describe("IMAP folder discovery", () => {
  test("marks the folders a provider fills from the others", () => {
    const gmail = (path: string, attribute: string | undefined, specialUse?: string): ListResponse => ({
      ...listedFolder(path, true),
      flags: new Set(["\\HasNoChildren", ...(attribute ? [attribute] : [])]),
      ...(specialUse ? { specialUse } : {}),
    });
    const folders = [
      gmail("[Gmail]/All Mail", "\\All", "\\All"),
      gmail("[Gmail]/Important", "\\Important"),
      gmail("[Gmail]/Starred", "\\Flagged", "\\Flagged"),
      gmail("[Gmail]/Sent Mail", "\\Sent", "\\Sent"),
      gmail("Shared/Support", undefined),
    ].map(mapFolder);

    expect(folders.map(({ path, role, providerCollection }) => [path, role, providerCollection])).toEqual([
      ["[Gmail]/All Mail", "all", true],
      ["[Gmail]/Important", "other", true],
      ["[Gmail]/Starred", "other", true],
      ["[Gmail]/Sent Mail", "sent", false],
      ["Shared/Support", "other", false],
    ]);
  });
});

describe("IMAP envelope UID batching", () => {
  test("finds existing messages without scanning every sparse UID window", async () => {
    const probes: Array<[number, number]> = [];
    const first = await selectUidBatch({
      lowUid: 1,
      highUid: 10_000_000,
      limit: 2,
      search: sparseSearch([3, 100, 9_999_999], probes),
    });
    expect(first).toEqual({ uids: [100, 9_999_999], nextHighUid: 99 });
    expect(probes.length).toBeLessThanOrEqual(12);

    const second = await selectUidBatch({
      lowUid: 1,
      highUid: first.nextHighUid!,
      limit: 2,
      search: sparseSearch([3, 100, 9_999_999], []),
    });
    expect(second).toEqual({ uids: [3], nextHighUid: null });
  });

  test("returns the newest dense batch and a stable continuation", async () => {
    const all = Array.from({ length: 1_000 }, (_, index) => index + 1);
    const result = await selectUidBatch({
      lowUid: 1,
      highUid: 1_000,
      limit: 200,
      search: sparseSearch(all, []),
    });
    expect(result.uids).toEqual(Array.from({ length: 200 }, (_, index) => index + 801));
    expect(result.nextHighUid).toBe(800);
  });
});

describe("IMAP source downloads", () => {
  const requests = [1, 2, 3].map((uid) => ({ key: `message-${uid}`, uidValidity: "10", uid }));
  const source = (uid: number) => ({ meta: { expectedSize: 1, contentType: "message/rfc822" }, content: Readable.from([String(uid)]) });

  test("rejects a source that ends after the selected connection becomes unusable", async () => {
    const content = new PassThrough();
    const client = {
      usable: true,
      mailbox: { path: "INBOX", delimiter: "/", flags: new Set<string>(), uidValidity: 10n, uidNext: 4, exists: 3 },
      search: async () => [],
      fetchOne: async (): Promise<false> => false,
      download: async () => ({ meta: { expectedSize: 128 * 1024, contentType: "message/rfc822" }, content }),
    };
    let receivedBytes = 0;
    const batch = downloadSelectedSources(client, requests.slice(0, 1), async (download) => {
      content.write(Buffer.alloc(64 * 1024, "a"));
      for await (const chunk of download.stream) {
        receivedBytes += chunk.length;
        // The connection can close while hydration waits for its memory reservation.
        Object.assign(client, { usable: false, mailbox: false });
        content.end();
      }
    });
    await expect(batch).rejects.toMatchObject({ code: "IMAP_CONNECTION_LOST" });
    expect(receivedBytes).toBe(64 * 1024);
    expect(content.destroyed).toBe(true);
  });

  test("delivers the exact source bytes and expected size on a usable connection", async () => {
    const chunks = [Buffer.from("Subject: Test\r\n\r\n"), Buffer.from([0, 128, 255]), Buffer.from("\r\nbody")];
    const expected = Buffer.concat(chunks);
    const received: Buffer[] = [];
    await downloadSelectedSources(
      {
        usable: true,
        mailbox: { path: "INBOX", delimiter: "/", flags: new Set<string>(), uidValidity: 10n, uidNext: 4, exists: 3 },
        search: async () => [],
        fetchOne: async (): Promise<false> => false,
        download: async () => ({
          meta: { expectedSize: expected.length, contentType: "message/rfc822" },
          content: Readable.from(chunks),
        }),
      },
      requests.slice(0, 1),
      async (download) => {
        expect(download.expectedSize).toBe(expected.length);
        for await (const chunk of download.stream) received.push(chunk);
      },
    );
    expect(Buffer.concat(received)).toEqual(expected);
  });

  const probeSources: Array<[string, Buffer]> = [
    ["nonempty", Buffer.from("M")],
    ["zero-length", Buffer.alloc(0)],
  ];
  test.each(probeSources)("an empty retry after a %s source probe uses no missing-source attempt", async (_label, probeSource) => {
    let downloads = 0;
    const consumed: string[] = [];
    const batch = downloadSelectedSources(
      {
        usable: true,
        mailbox: { path: "INBOX", delimiter: "/", flags: new Set<string>(), uidValidity: 10n, uidNext: 4, exists: 3 },
        download: async () => {
          downloads += 1;
          return {};
        },
        search: async () => [1],
        fetchOne: async (uid, query, options) => {
          expect(query).toEqual({ uid: true, source: { start: 0, maxLength: 1 } });
          expect(options).toEqual({ uid: true });
          return { uid: Number(uid), seq: 1, source: probeSource };
        },
      },
      requests,
      async (download) => {
        consumed.push(download.key);
      },
    );
    await expect(batch).rejects.toMatchObject({ code: "ETHROTTLE", foundUids: [1] });
    await batch.catch((error: unknown) => expect(isTransientProviderFailure(error)).toBe(true));
    expect(downloads).toBe(2);
    expect(consumed).toEqual([]);
  });

  test("stop before requesting the next source when the consumer ends the batch", async () => {
    const consumed: string[] = [];
    let downloads = 0;
    const first = source(1);
    const client = {
      search: async () => [],
      fetchOne: async (): Promise<false> => false,
      usable: true,
      mailbox: { path: "INBOX", delimiter: "/", flags: new Set<string>(), uidValidity: 10n, uidNext: 4, exists: 3 },
      download: async (uid: number) => {
        downloads += 1;
        return uid === 1 ? first : source(uid);
      },
    };
    await downloadSelectedSources(client, requests, async (download) => {
      consumed.push(download.key);
      return "stop";
    });
    expect(consumed).toEqual(["message-1"]);
    expect(downloads).toBe(1);
    expect(first.content.destroyed).toBe(true);
  });

  test("skip a UID the provider no longer has and keep streaming the rest of the batch", async () => {
    const consumed: string[] = [];
    await downloadSelectedSources(
      {
        search: async () => [],
        fetchOne: async (): Promise<false> => false,
        usable: true,
        mailbox: { uidValidity: 10n } as never,
        // FETCH for an expunged UID returns no message; imapflow then resolves an empty object.
        download: async (uid) => (uid === 2 ? {} : source(uid)),
      },
      requests,
      async (download) => {
        consumed.push(download.key);
      },
    );
    expect(consumed).toEqual(["message-1", "message-3"]);
  });

  test("fail the batch instead of skipping the rest when the connection closed between downloads", async () => {
    const client = {
      search: async () => [],
      fetchOne: async (): Promise<false> => false,
      usable: true,
      mailbox: { uidValidity: 10n } as never,
      download: async (uid: number) => source(uid),
    };
    const consumed: string[] = [];
    const batch = downloadSelectedSources(client, requests, async (download) => {
      consumed.push(download.key);
      // The server drops the connection after the first message; imapflow then answers every download with {}.
      Object.assign(client, { usable: false, mailbox: false, download: async () => ({}) });
    });
    await expect(batch).rejects.toMatchObject({ code: "IMAP_CONNECTION_LOST" });
    expect(consumed).toEqual(["message-1"]);
  });

  test("report no expected size when the FETCH response carried none", async () => {
    const sizes: Array<number | null> = [];
    await downloadSelectedSources(
      {
        search: async () => [],
        fetchOne: async (): Promise<false> => false,
        usable: true,
        mailbox: { uidValidity: 10n } as never,
        download: async (uid) => ({ meta: { contentType: "message/rfc822" }, content: Readable.from([String(uid)]) }),
      },
      requests.slice(0, 1),
      async (download) => {
        sizes.push(download.expectedSize);
      },
    );
    expect(sizes).toEqual([null]);
  });
});

describe("IMAP message state", () => {
  // Like imapflow against a server with X-GM-EXT-1: labels come back only when the query asks for them.
  const gmailMessage = (query: { labels?: boolean }): FetchMessageObject => ({
    seq: 1,
    uid: 7,
    flags: new Set(["\\Seen", "$Forwarded"]),
    ...(query.labels ? { labels: new Set(["\\Important", "Projects"]) } : {}),
    envelope: { date: new Date("2026-07-13T12:00:00.000Z"), messageId: "<state@example.test>" },
  });

  test("reports Gmail labels among the keywords exactly as sync stores them", async () => {
    const state = await fetchRemoteMessageState({ fetchOne: async (_uid, query) => gmailMessage(query), search: async () => [7] }, 7);
    const synced = await mapFetchedEnvelope(gmailMessage({ labels: true }), {
      folderPath: "INBOX",
      folderStableKey: "inbox",
      uidValidity: "10",
      highUid: 7,
      limit: 1,
    });
    // An automation freezes the stored keywords as its precondition; a state read without the
    // labels would make every action on a labeled Gmail message fail as changed.
    expect(state).toMatchObject({ exists: true, flags: ["\\Seen"], messageId: "<state@example.test>" });
    expect(state.keywords).toEqual(synced.labels);
    expect(state.keywords).toEqual(["$Forwarded", "Projects", "\\Important"]);
  });

  const unconfirmedSearches: Array<[string, false | undefined | number[]]> = [
    ["a refused search", false],
    ["no selected mailbox", undefined],
    ["the message", [7]],
  ];
  test.each(unconfirmedSearches)("rejects an empty FETCH when the absence search answers with %s", async (_answer, found) => {
    let searches = 0;
    const read = fetchRemoteMessageState(
      {
        fetchOne: async () => false,
        search: async (query, options) => {
          searches += 1;
          expect(query).toEqual({ uid: "7" });
          expect(options).toEqual({ uid: true });
          return found;
        },
      },
      7,
    );
    await expect(read).rejects.toMatchObject({ code: "ETHROTTLE" });
    expect(searches).toBe(1);
  });

  test("preserves a thrown absence search error and its cause", async () => {
    const cause = new Error("Socket closed");
    const error = Object.assign(new Error("Connection not available", { cause }), { code: "NoConnection" });
    const read = fetchRemoteMessageState(
      {
        fetchOne: async () => false,
        search: async () => {
          throw error;
        },
      },
      7,
    );
    await expect(read).rejects.toBe(error);
  });

  test("reports a message the folder no longer has as missing", async () => {
    expect(await fetchRemoteMessageState({ fetchOne: async () => false, search: async () => [] }, 7)).toEqual({
      exists: false,
      flags: [],
      keywords: [],
      messageId: null,
      modseq: null,
    });
  });
});

describe("IMAP folder status", () => {
  test("reports a mailbox without persistent mod-sequences as one without CONDSTORE", () => {
    const status = { uidValidity: 7n, uidNext: 42, messages: 3 };
    expect(folderStatusSnapshot({ ...status, highestModseq: 0n }).highestModseq).toBeNull();
    expect(folderStatusSnapshot({ ...status, highestModseq: 9n }).highestModseq).toBe("9");
    expect(folderStatusSnapshot(status)).toEqual({ uidValidity: "7", uidNext: 42, highestModseq: null, messages: 3 });
  });

  test("rejects a status without UIDVALIDITY or UIDNEXT", () => {
    expect(() => folderStatusSnapshot({ uidValidity: 7n, messages: 3 })).toThrow(
      expect.objectContaining({ code: "INCOMPLETE_FOLDER_STATUS" }),
    );
  });
});

describe("IMAP status of many folders", () => {
  const status = (path: string, messages = 1) => ({ path, messages, uidNext: messages + 1, uidValidity: 7n, highestModseq: 9n });
  const snapshot = (messages = 1) => ({ messages, uidNext: messages + 1, uidValidity: "7", highestModseq: "9" });
  const refusal = () => Object.assign(new Error("Command failed"), { responseStatus: "NO" });
  type Client = Parameters<typeof readFolderStatuses>[0];

  test("reads all folders with one command", async () => {
    const client = {
      capabilities: new Map([["LIST-STATUS", true]]),
      // The server refuses one folder, leaves one out, and names one nobody asked for.
      list: async () => [
        { path: "INBOX", status: status("INBOX") },
        { path: "A", status: status("A", 4) },
        { path: "Refused", status: { path: "Refused", error: refusal() } },
        { path: "Other", status: status("Other") },
      ],
    };
    expect(Object.fromEntries(await readFolderStatuses(client as unknown as Client, ["INBOX", "A", "Refused", "Gone"]))).toEqual({
      INBOX: snapshot(),
      A: snapshot(4),
      Refused: null,
      Gone: null,
    });
  });

  // The real client library against a scripted server, for the commands that reach the server. `silent`
  // names a common command that the server announces and never answers.
  for (const common of [true, false, "silent"] as const)
    test(`${common === "silent" ? "a common command without an answer ends with the signal" : common ? "reads folders from the wire with one command" : "a server without the common command is asked nothing"}`, async () => {
      const folders = { INBOX: 1, A: 4, B: 2 };
      const values = (messages: number) => `(MESSAGES ${messages} UIDNEXT ${messages + 1} UIDVALIDITY 7 HIGHESTMODSEQ 9)`;
      const commands: string[] = [];
      const controller = new AbortController();
      const server = Bun.listen({
        hostname: "127.0.0.1",
        port: 0,
        socket: {
          open: (socket) => void socket.write("* OK fixture ready\r\n"),
          data: (socket, data) => {
            for (const line of data.toString().split("\r\n").filter(Boolean)) {
              const [tag, command] = line.split(" ");
              if (command === "CAPABILITY")
                socket.write(`* CAPABILITY IMAP4rev1 CONDSTORE LIST-EXTENDED${common ? " LIST-STATUS" : ""}\r\n`);
              if (line.includes("STATUS")) commands.push(command!);
              if (common === "silent" && line.includes("STATUS (")) {
                controller.abort(new Error("too late"));
                continue;
              }
              if (command === "LIST" && line.includes("*"))
                for (const [path, messages] of Object.entries(folders))
                  socket.write(`* LIST () "/" ${path}\r\n${line.includes("STATUS (") ? `* STATUS ${path} ${values(messages)}\r\n` : ""}`);
              socket.write(`${tag} OK done\r\n`);
            }
          },
        },
      });
      const session = trackImapSession(
        new ImapFlow({
          host: "127.0.0.1",
          port: server.port,
          secure: false,
          doSTARTTLS: false,
          disableAutoIdle: true,
          auth: { user: "user", pass: "fixture-password" },
          logger: false,
        }),
      );
      const config = { username: "user", imap: {}, smtp: {} } as unknown as ProviderConnectionInput;
      try {
        const read = withSharedImapSession(
          config,
          async () => session,
          (shared) => imapSmtpConnector.getFolderStatuses(shared, ["INBOX", "B", "A"], controller.signal),
          { look: true },
        );
        if (common === "silent") await expect(read).rejects.toThrow();
        else expect(Object.fromEntries(await read)).toEqual(common ? { INBOX: snapshot(1), A: snapshot(4), B: snapshot(2) } : {});
      } finally {
        server.stop(true);
      }
      expect(session.client.usable).toBe(false);
      expect(commands).toEqual(common ? ["LIST"] : []);
    });
});

describe("IMAP draft count", () => {
  const client = (capabilities: string[], result: number[] | { count?: number } | false) => {
    const queries: unknown[] = [];
    const options: unknown[] = [];
    return {
      queries,
      options,
      client: {
        capabilities: new Map(capabilities.map((name) => [name, true])),
        enabled: new Set<string>(),
        search: async (query: unknown, searchOptions: unknown) => {
          queries.push(query);
          options.push(searchOptions);
          return result;
        },
      } as never,
    };
  };

  test("counts the UIDs the server reports as drafts", async () => {
    const imap = client(["IMAP4rev1"], [3, 9, 12]);
    expect(await countDraftUids(imap.client, 20)).toBe(3);
    expect(imap.queries).toEqual([{ draft: true, uid: "1:20" }]);
  });

  test("asks a server with ESEARCH for the count instead of every UID", async () => {
    const imap = client(["IMAP4rev1", "ESEARCH"], { count: 60_000 });
    expect(await countDraftUids(imap.client, 90_000)).toBe(60_000);
    expect(imap.options).toEqual([{ uid: true, returnOptions: ["COUNT"] }]);
    await expect(countDraftUids(client(["IMAP4rev1", "ESEARCH"], {}).client, 90_000)).rejects.toMatchObject({ code: "IMAP_SEARCH_FAILED" });
  });

  test("counts Gmail's drafts by their Drafts label", async () => {
    const gmail = client(["IMAP4rev1", "X-GM-EXT-1"], [4]);
    expect(await countDraftUids(gmail.client, 8)).toBe(1);
    expect(gmail.queries).toEqual([{ gmraw: "in:drafts", uid: "1:8" }]);
  });

  test("counts no drafts in an empty folder without asking the server", async () => {
    const empty = client(["IMAP4rev1"], false);
    expect(await countDraftUids(empty.client, 0)).toBe(0);
    expect(empty.queries).toEqual([]);
  });

  test("fails instead of counting zero drafts when the server refused the search", async () => {
    await expect(countDraftUids(client([], false).client, 5)).rejects.toMatchObject({ code: "IMAP_SEARCH_FAILED" });
  });
});

describe("IMAP envelope mapping", () => {
  const request = { folderPath: "INBOX", folderStableKey: "inbox", uidValidity: "10", highUid: 1, limit: 1 };

  test("keep a Date header imapflow could not parse out of the sent time", async () => {
    const mapped = await mapFetchedEnvelope(
      { seq: 1, uid: 1, envelope: { date: "not a real date", subject: "Hello" } } satisfies FetchMessageObject,
      request,
    );
    expect(mapped.sentAt).toBeNull();
    expect(mapped.internalDate).toEqual(new Date(0));
  });

  test("use a parsed Date header as the sent time and internal date fallback", async () => {
    const date = new Date("2026-07-13T12:00:00.000Z");
    const mapped = await mapFetchedEnvelope({ seq: 1, uid: 1, envelope: { date } } satisfies FetchMessageObject, request);
    expect(mapped.sentAt).toEqual(date);
    expect(mapped.internalDate).toEqual(date);
  });

  test("fall back to the sent time when imapflow could not parse the INTERNALDATE", async () => {
    const date = new Date("2026-07-13T12:00:00.000Z");
    const mapped = await mapFetchedEnvelope(
      { seq: 1, uid: 1, internalDate: "not a real date", envelope: { date } } satisfies FetchMessageObject,
      request,
    );
    expect(mapped.internalDate).toEqual(date);
  });

  test("use a parsed INTERNALDATE as the internal date", async () => {
    const internalDate = new Date("2026-07-14T08:30:00.000Z");
    const mapped = await mapFetchedEnvelope(
      { seq: 1, uid: 1, internalDate, envelope: { date: new Date("2026-07-13T12:00:00.000Z") } } satisfies FetchMessageObject,
      request,
    );
    expect(mapped.internalDate).toEqual(internalDate);
  });

  test("drop NUL characters that decoded header words would put into stored text", async () => {
    const mapped = await mapFetchedEnvelope(
      {
        seq: 1,
        uid: 1,
        envelope: {
          subject: "Hel\u0000lo",
          from: [{ name: "Sen\u0000der", address: "sender@example.test" }],
          to: [{ name: "\u0000", address: "recipient@example.test" }],
        },
        bodyStructure: {
          type: "application/pdf",
          parameters: { name: "re\u0000port.pdf" },
          dispositionParameters: { "file\u0000name": "report.pdf" },
        },
      } satisfies FetchMessageObject,
      request,
    );
    expect(mapped.subject).toBe("Hello");
    expect(mapped.addresses.from).toEqual([{ name: "Sender", address: "sender@example.test" }]);
    expect(mapped.addresses.to).toEqual([{ name: null, address: "recipient@example.test" }]);
    expect(mapped.mimeStructure).toMatchObject({ parameters: { name: "report.pdf" }, dispositionParameters: { filename: "report.pdf" } });
  });

  test("drop NUL characters from Message-IDs, References, and raw protocol headers", async () => {
    const mapped = await mapFetchedEnvelope(
      {
        seq: 1,
        uid: 1,
        envelope: { messageId: "<id\u0000@example.test>", inReplyTo: "<\u0000parent@example.test>" },
        // `PGIAY0BleGFtcGxlLnRlc3Q+` decodes to `<b\0c@example.test>`.
        headers: Buffer.from(
          "References: <a@example.test> =?UTF-8?B?PGIAY0BleGFtcGxlLnRlc3Q+?=\r\nList-ID: Li\u0000st <list.example.test>\r\n\r\n",
        ),
      } satisfies FetchMessageObject,
      request,
    );
    expect(mapped.messageId).toBe("<id@example.test>");
    expect(mapped.inReplyTo).toBe("<parent@example.test>");
    expect(mapped.references).toEqual(["<a@example.test>", "<bc@example.test>"]);
    expect(mapped.protocolFacts?.list.id).toBe("List <list.example.test>");
  });
});

describe("IMAP References parsing", () => {
  test("completes for an empty header block", async () => {
    expect(await parseReferences(Buffer.from("\r\n"))).toEqual([]);
  });

  test("returns every referenced Message-ID", async () => {
    expect(await parseReferences(Buffer.from("References: <first@example.com> <second@example.com>\r\n\r\n"))).toEqual([
      "<first@example.com>",
      "<second@example.com>",
    ]);
  });

  test("freezes protocol facts used by automatic reply guards", async () => {
    const parsed = await parseEnvelopeHeaders(
      Buffer.from(
        [
          "References: <first@example.com>",
          "Return-Path: <sender@example.com>",
          "Auto-Submitted: no",
          "Precedence: bulk",
          "List-ID: Example list <list.example.com>",
          "List-Unsubscribe: <mailto:leave@example.com>, <https://example.com/unsubscribe>",
          "List-Unsubscribe-Post: List-Unsubscribe=One-Click",
          "X-Auto-Response-Suppress: OOF, AutoReply",
          "Importance: high",
          "Disposition-Notification-To: sender@example.com",
          "X-Spam-Flag: NO",
          "Content-Type: multipart/report; report-type=delivery-status",
          "",
          "",
        ].join("\r\n"),
      ),
    );
    expect(parsed.references).toEqual(["<first@example.com>"]);
    expect(parsed.protocolFacts).toMatchObject({
      version: 1,
      returnPath: "<sender@example.com>",
      autoSubmitted: "no",
      precedence: "bulk",
      autoResponseSuppress: "OOF, AutoReply",
      contentType: "multipart/report; report-type=delivery-status",
      deliveryStatus: true,
      list: {
        id: "Example list <list.example.com>",
        unsubscribe: ["mailto:leave@example.com", "https://example.com/unsubscribe"],
        unsubscribePost: "List-Unsubscribe=One-Click",
      },
      priority: { importance: "high" },
      receipts: { dispositionNotificationTo: "sender@example.com" },
      spam: { flag: "NO" },
    });
  });
});

describe("IMAP quota normalization", () => {
  test("accepts the documented ImapFlow response shape", () => {
    expect(
      normalizeImapQuotaEvidence({
        storage: { used: 1_024, limit: 4_096 },
        messages: { used: 2, limit: 10 },
      }),
    ).toEqual({
      status: "supported",
      storage: { used: 1_024, limit: 4_096 },
      messages: { used: 2, limit: 10 },
    });
  });

  test("accepts the current runtime response shape and zero limits", () => {
    expect(
      normalizeImapQuotaEvidence({
        path: "INBOX",
        storage: { usage: 0, limit: 0 },
        message: { usage: 3, limit: 20 },
      }),
    ).toEqual({
      status: "supported",
      storage: { used: 0, limit: 0 },
      messages: { used: 3, limit: 20 },
    });
  });

  test("rejects malformed provider evidence", () => {
    expect(
      normalizeImapQuotaEvidence({
        storage: { limit: 4_096 },
      }),
    ).toBeNull();
  });
});

describe("IMAP folder rename", () => {
  test("restores a subscription that the provider drops during rename", async () => {
    const calls: string[] = [];
    await renameImapFolder(
      {
        list: async () => [listedFolder("Cloud Source", true)],
        mailboxRename: async (path, newPath) => {
          calls.push(`rename:${String(path)}:${String(newPath)}`);
          return { path: String(newPath), newPath: String(newPath) };
        },
        mailboxSubscribe: async (path) => {
          calls.push(`subscribe:${String(path)}`);
          return true;
        },
      },
      "Cloud Source",
      "Cloud Renamed",
    );

    expect(calls).toEqual(["rename:Cloud Source:Cloud Renamed", "subscribe:Cloud Renamed"]);
  });

  test("does not add a subscription to an unsubscribed folder", async () => {
    let subscribed = false;
    await renameImapFolder(
      {
        list: async () => [listedFolder("Cloud Source", false)],
        mailboxRename: async () => ({ path: "Cloud Renamed", newPath: "Cloud Renamed" }),
        mailboxSubscribe: async () => {
          subscribed = true;
          return true;
        },
      },
      "Cloud Source",
      "Cloud Renamed",
    );

    expect(subscribed).toBe(false);
  });

  test("reports a partial failure when the rename succeeded but resubscribe did not", async () => {
    await expect(
      renameImapFolder(
        {
          list: async () => [listedFolder("Cloud Source", true)],
          mailboxRename: async () => ({ path: "Cloud Renamed", newPath: "Cloud Renamed" }),
          mailboxSubscribe: async () => false,
        },
        "Cloud Source",
        "Cloud Renamed",
      ),
    ).rejects.toMatchObject({ code: "REMOTE_RENAME_SUBSCRIBE_PARTIAL" });
  });
});

describe("IMAP UIDVALIDITY fencing", () => {
  test("rejects stale or unavailable selected mailbox identities", () => {
    expect(() => assertUidValidity("42", "42")).not.toThrow();
    expect(() => assertUidValidity("43", "42")).toThrow(expect.objectContaining({ code: "UIDVALIDITY_CHANGED" }));
    expect(() => assertUidValidity(null, "42")).toThrow(expect.objectContaining({ code: "UIDVALIDITY_CHANGED" }));
  });

  test("treats a dropped connection as a transport failure instead of an empty result", () => {
    const selected = { uidValidity: 42n } as never;
    expect(() => assertSelectedMailbox({ usable: true, mailbox: selected }, "42")).not.toThrow();
    expect(() => assertSelectedMailbox({ usable: true, mailbox: false }, "42")).toThrow(
      expect.objectContaining({ code: "IMAP_CONNECTION_LOST" }),
    );
    expect(() => assertSelectedMailbox({ usable: false, mailbox: selected }, "42")).toThrow(
      expect.objectContaining({ code: "IMAP_CONNECTION_LOST" }),
    );
    expect(() => assertSelectedMailbox({ usable: true, mailbox: { uidValidity: 43n } as never }, "42")).toThrow(
      expect.objectContaining({ code: "UIDVALIDITY_CHANGED" }),
    );
  });
});

describe("SMTP capability connection", () => {
  const listen = (handlers: { open(socket: Socket): void; data?(socket: Socket, data: Buffer): void }) =>
    Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { open: handlers.open, data: handlers.data ?? (() => undefined) } });
  const connectionTo = (port: number) =>
    new SMTPConnection({
      host: "127.0.0.1",
      port,
      secure: false,
      ignoreTLS: true,
      connectionTimeout: 5_000,
      greetingTimeout: 5_000,
      socketTimeout: 5_000,
    });

  test("connects after the server's greeting and EHLO response", async () => {
    const server = listen({
      open: (socket) => {
        socket.write("220 fixture ESMTP\r\n");
      },
      data: (socket, data) => {
        if (data.toString().startsWith("EHLO")) socket.write("250-fixture\r\n250 SIZE 1000\r\n");
      },
    });
    const connection = connectionTo(server.port);
    try {
      await expect(connectSmtpConnection(connection)).resolves.toBeUndefined();
    } finally {
      connection.close();
      server.stop(true);
    }
  });

  test("fails instead of waiting forever when the server closes before its greeting", async () => {
    const server = listen({
      open: (socket) => {
        socket.end();
      },
    });
    const connection = connectionTo(server.port);
    try {
      await expect(connectSmtpConnection(connection)).rejects.toMatchObject({ code: "ECONNECTION" });
    } finally {
      connection.close();
      server.stop(true);
    }
  });

  test("settles with the abort reason while the server withholds its greeting", async () => {
    const opened = Promise.withResolvers<void>();
    const server = listen({
      open: () => {
        opened.resolve();
      },
    });
    const connection = connectionTo(server.port);
    const controller = new AbortController();
    const reason = new Error("rediscovery deadline passed");
    try {
      const connecting = connectSmtpConnection(connection, controller.signal);
      await opened.promise;
      controller.abort(reason);
      await expect(connecting).rejects.toBe(reason);
    } finally {
      connection.close();
      server.stop(true);
    }
  });
});

describe("small sources in one command", () => {
  const source = (uid: number) => Buffer.from(`Subject: ${uid}\r\n\r\nText ${uid}`);
  type Reply = { uid: number; bytes?: Buffer };
  const serve = (replies: Reply[], options: { end?: number; closeAfter?: number } = {}) => {
    const commands: string[] = [];
    const client = {
      usable: true,
      mailbox: { path: "INBOX", delimiter: "/", flags: new Set<string>(), uidValidity: 10n, uidNext: 10, exists: 9 },
      async *fetch(range: unknown, query: { source?: unknown }) {
        commands.push(`${range} ${JSON.stringify(query.source)}`);
        for (const [index, reply] of replies.entries()) {
          if (index === options.closeAfter) throw Object.assign(new Error("Connection closed"), { code: "EConnectionClosed" });
          yield { uid: reply.uid, seq: reply.uid, source: reply.bytes };
        }
      },
      async fetchOne(range: unknown, query: { source?: { start: number } }) {
        commands.push(`${range} from ${query.source?.start}`);
        return { uid: Number(range), seq: 1, source: query.source?.start === options.end ? Buffer.alloc(0) : Buffer.from("x") };
      },
    };
    return { client: client as never, commands };
  };
  const fetchAll = async (server: ReturnType<typeof serve>, messages: { uid: number; sizeBytes: number }[], uidValidity = "10") => {
    const delivered = new Map<number, string>();
    const done = fetchSelectedSmallSources(server.client, { uidValidity, messages, maxBytes: 100 }, (uid, bytes) => {
      delivered.set(uid, bytes.toString());
    });
    return {
      delivered,
      error: await done.then(
        () => null,
        (error: { code?: string }) => error.code,
      ),
    };
  };
  const wanted = (...uids: number[]) => uids.map((uid) => ({ uid, sizeBytes: source(uid).length }));

  test("one command brings all of them, and one that is gone, empty or too large is left out", async () => {
    const server = serve([
      { uid: 1, bytes: source(1) },
      { uid: 3, bytes: Buffer.alloc(0) },
      { uid: 4, bytes: Buffer.alloc(101, "x") },
      { uid: 5 },
      { uid: 6, bytes: source(6) },
      { uid: 8, bytes: source(8) },
    ]);
    const { delivered, error } = await fetchAll(server, wanted(1, 2, 3, 4, 5, 6));
    expect(error).toBeNull();
    expect([...delivered]).toEqual([1, 6].map((uid) => [uid, source(uid).toString()]));
    expect(server.commands).toEqual(['1:6 {"start":0,"maxLength":101}']);
  });

  test("a source shorter than announced counts only when the server confirms its end", async () => {
    const overstated = [{ uid: 1, sizeBytes: source(1).length + 5 }];
    const confirmed = await fetchAll(serve([{ uid: 1, bytes: source(1) }], { end: source(1).length }), overstated);
    expect([...confirmed.delivered.keys()]).toEqual([1]);
    const cut = await fetchAll(serve([{ uid: 1, bytes: source(1) }]), overstated);
    expect(cut).toMatchObject({ error: null });
    expect(cut.delivered.size).toBe(0);
  });

  test("a lost connection keeps what was delivered, and a replaced folder delivers nothing", async () => {
    const lost = await fetchAll(
      serve(
        [1, 2, 3].map((uid) => ({ uid, bytes: source(uid) })),
        { closeAfter: 2 },
      ),
      wanted(1, 2, 3),
    );
    expect(lost.error).toBe("EConnectionClosed");
    expect([...lost.delivered.keys()]).toEqual([1, 2]);
    const replaced = await fetchAll(serve([{ uid: 1, bytes: source(1) }]), wanted(1), "11");
    expect(replaced.error).toBeTruthy();
    expect(replaced.delivered.size).toBe(0);
  });
});
