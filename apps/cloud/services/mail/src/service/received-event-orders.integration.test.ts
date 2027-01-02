import { beforeAll, expect, test } from "bun:test";
import { Readable } from "node:stream";
import { sql } from "@k2b/cloud";
import { createAppEventTestHarness } from "@k2b/cloud/events/testing";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { mailCapabilities } from "../capabilities";
import { newShortId } from "../lib/short-id";
import { migrate } from "../migrate";
import type { ConnectorEnvelope } from "./connectors";
import { hydrateMessageFromSource } from "./message-hydration";
import { ingestEnvelope } from "./sync-runtime";

/**
 * One new message reaches the mailbox with two copies, and Mail may find an old or missed copy of it
 * in Archive. This plays every order of the copies and of their texts.
 */
const PLACES = ["All", "INBOX", "Junk", "Trash", "Sent"] as const;
type Place = (typeof PLACES)[number] | "Archive";
type Copy = "first" | "second" | "imported";
type Step = { does: "arrives" | "gets its text"; copy: Copy };

/** The copies in one group are one message for Mail as soon as they appear. Only the text joins the others. */
const RECOGNIZED = {
  "all by their Message-ID": [["first", "second", "imported"]],
  "the new ones by subject and date": [["first", "second"], ["imported"]],
  "the first and the imported one by subject and date": [["first", "imported"], ["second"]],
  "none, same subject": [["first"], ["second"], ["imported"]],
  "none, no subject": [["first"], ["second"], ["imported"]],
} as const satisfies Record<string, Copy[][]>;
type Recognized = keyof typeof RECOGNIZED;

/** `with the first`: Mail stores both in one commit, which only happens in the same folder. */
type Import = "none" | "before" | "with the first" | "between" | "after";
type Sequence = {
  place: Place;
  recognized: Recognized;
  imported: Import;
  steps: Step[];
  /** Mail gave up on the text of the first copy, and the second one has the same arrival time. */
  givenUp?: boolean;
};

const arrivalsOf = (imported: Import): Copy[] => {
  if (imported === "none") return ["first", "second"];
  if (imported === "between") return ["first", "imported", "second"];
  return imported === "after" ? ["first", "second", "imported"] : ["imported", "first", "second"];
};

/** Every order in which the texts can come: each one at any time after its message appeared. */
const ordersOf = (arrivals: Copy[], groups: readonly (readonly Copy[])[]): Step[][] => {
  const texts = groups.flatMap((group) => arrivals.find((copy) => group.includes(copy)) ?? []);
  const next = (arrived: number, missing: Copy[]): Step[][] => {
    if (arrived === arrivals.length && missing.length === 0) return [[]];
    const orders: Step[][] = [];
    if (arrived < arrivals.length)
      for (const rest of next(arrived + 1, missing)) orders.push([{ does: "arrives", copy: arrivals[arrived]! }, ...rest]);
    for (const copy of missing) {
      if (arrivals.indexOf(copy) >= arrived) continue;
      const others = missing.filter((other) => other !== copy);
      for (const rest of next(arrived, others)) orders.push([{ does: "gets its text", copy }, ...rest]);
    }
    return orders;
  };
  return next(0, texts);
};

const sequences: Sequence[] = PLACES.flatMap((place) =>
  (Object.keys(RECOGNIZED) as Recognized[]).flatMap((recognized) =>
    (["none", "before", "with the first", "between", "after"] as const)
      .filter((imported) => imported !== "with the first" || (place === "INBOX" && !isRecognizedImport(recognized)))
      .flatMap((imported) =>
        ordersOf(arrivalsOf(imported), RECOGNIZED[recognized]).map((steps) => ({ place, recognized, imported, steps })),
      ),
  ),
);

function isRecognizedImport(recognized: Recognized): boolean {
  return RECOGNIZED[recognized].some((group) => group.some((copy) => copy === "imported") && group.length > 1);
}

/** Cases that the documentation names, each with the number of events that it promises. */
const DOCUMENTED: { reason: string; applies: (sequence: Sequence) => boolean; events: readonly number[] }[] = [
  {
    reason:
      "All Mail, then an import that Mail recognizes at once: 'If such an import consumes a pending receipt, a later move does not publish it.'",
    applies: ({ place, recognized, imported }) => place === "All" && imported === "between" && recognized === "all by their Message-ID",
    events: [0],
  },
  {
    reason: "Junk or Trash, then recognized in the Inbox: 'restoring the message later does not create a receipt.'",
    applies: ({ place, recognized, imported }) =>
      (place === "Junk" || place === "Trash") &&
      (recognized === "all by their Message-ID" || (recognized === "the new ones by subject and date" && imported === "none")),
    events: [0],
  },
  {
    reason: "The same, but a merge with the imported copy can change what Mail recognizes. In doubt the event starts.",
    applies: ({ place, recognized }) => (place === "Junk" || place === "Trash") && recognized === "the new ones by subject and date",
    events: [0, 1],
  },
];

/** What happened outside: a new message arrived. Was a copy of it in the mailbox before? */
const expectedEvents = (sequence: Sequence): readonly number[] => {
  const documented = DOCUMENTED.find(({ applies }) => applies(sequence));
  if (documented) return documented.events;
  if (sequence.imported !== "before") return [1];
  // Until the text of the older copy is there, nothing shows that it is one, unless Mail recognized it.
  const firstText = sequence.steps.find(({ does }) => does === "gets its text")!.copy;
  return firstText === "imported" || sequence.recognized === "all by their Message-ID" ? [0] : [0, 1];
};

const describeSequence = ({ place, recognized, imported, steps }: Sequence): string =>
  `first in ${place}; recognized: ${recognized}; import: ${imported}; ${steps.map(({ does, copy }) => `${copy} ${does}`).join(", ")}`;

suiteFor(
  "database",
  "nats",
  "valkey",
)("received event in every order", () => {
  type Mailbox = { id: string; resourceId: string; folders: Map<Place, string> };
  const createMailbox = async (): Promise<Mailbox> => {
    const [mailbox] = await sql<{ id: string }[]>`
      INSERT INTO mail.mailboxes (short_id, name) VALUES (${newShortId()}, 'Event orders') RETURNING id
    `;
    const [resource] = await sql<{ id: string }[]>`
      INSERT INTO mail.remote_resources (mailbox_id, remote_locator, server_identity, scope_fingerprint, status)
      VALUES (${mailbox!.id}::uuid, '{}'::jsonb, '{}'::jsonb, ${"e".repeat(64)}, 'active') RETURNING id
    `;
    const folders = new Map<Place, string>();
    for (const place of [...PLACES, "Archive"] as const) {
      const [folder] = await sql<{ id: string }[]>`
        INSERT INTO mail.folders (short_id, remote_resource_id, stable_key, name, role, sync_status)
        VALUES (${newShortId()}, ${resource!.id}::uuid, ${place}, ${place}, ${place.toLowerCase()}, 'current') RETURNING id
      `;
      folders.set(place, folder!.id);
    }
    return { id: mailbox!.id, resourceId: resource!.id, folders };
  };

  beforeAll(async () => {
    await migrate();
    createAppEventTestHarness("mail", mailCapabilities);
  });

  let uid = 0;
  /** Plays one sequence with a mail of its own and returns the events of the mail. */
  const play = async (
    mailbox: Mailbox,
    { place, recognized, imported, steps, givenUp }: Sequence,
  ): Promise<{ events: number; gone: number }> => {
    uid += 1;
    const label = `order-${uid}`;
    const messageId = recognized === "all by their Message-ID" ? `<${label}@example.test>` : null;
    const subject = recognized === "none, no subject" ? "" : `Re: ${label}`;
    const source = Buffer.from(
      [
        ...(messageId ? [`Message-ID: ${messageId}`] : []),
        "From: sender@example.test",
        "To: owner@example.test",
        ...(subject ? [`Subject: ${subject}`] : []),
        "Date: Sun, 01 Nov 2026 12:00:00 +0000",
        "",
        `Text of ${label}`,
      ].join("\r\n"),
    );
    const where: Record<Copy, Place> = {
      first: place,
      second: place === "INBOX" ? "Sent" : "INBOX",
      imported: imported === "with the first" ? place : "Archive",
    };
    const ids = new Map<Copy, string>();
    const arrive = async (db: typeof sql, copy: Copy): Promise<void> => {
      uid += 1;
      const group = RECOGNIZED[recognized].findIndex((copies) => copies.some((member) => member === copy));
      const message: ConnectorEnvelope = {
        remoteRef: { kind: "imap", folderStableKey: where[copy], uidValidity: "1", uid: String(uid), modseq: null },
        providerMessageId: null,
        providerThreadId: null,
        messageId,
        inReplyTo: null,
        references: [],
        subject,
        sentAt: new Date("2026-11-01T12:00:00Z"),
        internalDate: new Date(Date.UTC(2026, 10, 1, 12, givenUp && copy === "second" ? 0 : group)),
        sizeBytes: source.length,
        flags: [],
        labels: [],
        addresses: {
          from: [{ name: null, address: "sender@example.test" }],
          replyTo: [],
          to: [{ name: null, address: "owner@example.test" }],
          cc: [],
          bcc: [],
        },
        mimeStructure: { type: "text/plain", part: "1", size: source.length },
      };
      const id = await ingestEnvelope({
        db,
        mailboxId: mailbox.id,
        remoteResourceId: mailbox.resourceId,
        folderId: mailbox.folders.get(where[copy])!,
        message,
        // The first reading of a folder and catching up on one both store a copy this way.
        captureWorkflowTriggers: copy !== "imported",
      });
      ids.set(copy, id);
      if (givenUp && copy === "first")
        await db`UPDATE mail.message_contents SET hydration_status = 'failed', hydration_attempt = 5 WHERE id = ${id}::uuid`;
    };
    /** Loads the text of a message, unless it is there or the message was merged away. */
    const load = async (id: string): Promise<void> => {
      const [missing] = await sql`SELECT 1 FROM mail.message_contents WHERE id = ${id}::uuid AND hydration_status = 'envelope'`;
      if (missing) await hydrateMessageFromSource({ messageId: id, source: Readable.from([source]) });
    };
    const seen = new Set<string>();
    const shortIds = new Set<string>();
    const noteNames = async (): Promise<void> => {
      for (const id of ids.values()) seen.add(id);
      for (const { short_id } of await sql<{ short_id: string }[]>`
        SELECT short_id FROM mail.message_contents WHERE id IN (SELECT value::uuid FROM jsonb_array_elements_text(${[...seen]}::jsonb))
      `)
        shortIds.add(short_id);
    };
    for (const { does, copy } of steps) {
      if (does === "gets its text") await load(ids.get(copy)!);
      else if (imported === "with the first" && copy === "imported")
        await sql.begin(async (tx) => {
          await arrive(tx, "imported");
          await arrive(tx, "first");
        });
      else if (!(imported === "with the first" && copy === "first")) await sql.begin((tx) => arrive(tx, copy));
      await noteNames();
    }
    // A merge can change what Mail recognizes. Then a copy has a message of its own after all.
    for (const id of seen) await load(id);
    const [result] = await sql<{ events: number; gone: number }[]>`
      SELECT count(*)::int AS events,
        count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM mail.message_contents message WHERE message.short_id = payload->'subject'->>'id'))::int AS gone
      FROM events.outbox
      WHERE app_id = 'mail' AND kind = 'event' AND payload->'subject'->>'id' IN (SELECT jsonb_array_elements_text(${[...shortIds]}::jsonb))
    `;
    return result!;
  };

  test("a new message starts one event, unless a copy of it was in the mailbox before", async () => {
    const wrong: string[] = [];
    const waiting = [...sequences];
    await Promise.all(
      Array.from({ length: 4 }, async () => {
        const mailbox = await createMailbox();
        for (let sequence = waiting.shift(); sequence; sequence = waiting.shift()) {
          const { events, gone } = await play(mailbox, sequence);
          const expected = expectedEvents(sequence);
          if (!expected.includes(events) || gone > 0)
            wrong.push(
              `${describeSequence(sequence)}: ${events} events, ${gone} of them name no message, expected ${expected.join(" or ")}`,
            );
        }
      }),
    );
    expect(wrong).toEqual([]);
    const open = await sql`
      SELECT 1 FROM mail.remote_message_refs copy JOIN mail.folders folder ON folder.id = copy.folder_id
      JOIN mail.remote_resources resource ON resource.id = folder.remote_resource_id JOIN mail.mailboxes mailbox ON mailbox.id = resource.mailbox_id
      WHERE mailbox.name = 'Event orders' AND copy.received_event_started IS FALSE
    `;
    expect(open).toHaveLength(0);
  }, 300_000);

  test("a new message that Mail gave up on in another folder still starts its event in the Inbox", async () => {
    const mailbox = await createMailbox();
    const steps: Step[] = [
      { does: "arrives", copy: "first" },
      { does: "arrives", copy: "imported" },
      { does: "arrives", copy: "second" },
      { does: "gets its text", copy: "imported" },
      { does: "gets its text", copy: "second" },
    ];
    for (const place of ["All", "Junk", "Trash"] as const) {
      const sequence: Sequence = { place, recognized: "none, no subject", imported: "between", steps, givenUp: true };
      expect({ place, ...(await play(mailbox, sequence)) }).toEqual({ place, events: 1, gone: 0 });
    }
  });
});
