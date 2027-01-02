import { beforeAll, expect, test } from "bun:test";
import { Readable } from "node:stream";
import { sql } from "@k2b/cloud";
import { createAppEventTestHarness } from "@k2b/cloud/events/testing";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { mailCapabilities } from "../capabilities";
import { newShortId } from "../lib/short-id";
import { migrate } from "../migrate";
import { storeArrivalTexts } from "./arrival-text";
import type { ConnectorEnvelope } from "./connectors";
import { hydrateMessageFromSource, readMessageText } from "./message-hydration";
import { startWaitingReceivedEvents } from "./received-event";
import { ingestEnvelope } from "./sync-runtime";

/**
 * One new message reaches the mailbox with two copies, and Mail may find an old or missed copy of it
 * in another folder. This plays every order of the copies and of their texts, and lets Mail give up on each text.
 */
const PLACES = ["All", "INBOX", "Junk", "Trash", "Sent"] as const;
type Place = (typeof PLACES)[number] | "Archive";
type Copy = "first" | "second" | "imported";
type Step = { does: "arrives" | "arrives with its text" | "gets its text" | "is given up"; copy: Copy };

/**
 * The copies in one group are one message for Mail as soon as they appear. Only the text joins the
 * others. Mail recognizes a copy by its Message-ID, or by its subject and arrival time together.
 */
type Recognition = { groups: Copy[][]; identity: "Message-ID" | "subject" | "none"; times: "equal" | "by group" | "different" };
const ALL_COPIES: Copy[][] = [["first", "second", "imported"]];
const EACH_COPY: Copy[][] = [["first"], ["second"], ["imported"]];
const RECOGNIZED = {
  "all by their Message-ID": { groups: ALL_COPIES, identity: "Message-ID", times: "different" },
  "all by their Message-ID, equal times": { groups: ALL_COPIES, identity: "Message-ID", times: "equal" },
  "all by subject and time": { groups: ALL_COPIES, identity: "subject", times: "equal" },
  "the new ones by subject and time": { groups: [["first", "second"], ["imported"]], identity: "subject", times: "by group" },
  "the first and the imported one by subject and time": {
    groups: [["first", "imported"], ["second"]],
    identity: "subject",
    times: "by group",
  },
  "none, same subject": { groups: EACH_COPY, identity: "subject", times: "different" },
  "none, no subject": { groups: EACH_COPY, identity: "none", times: "different" },
  "none, no subject, equal times": { groups: EACH_COPY, identity: "none", times: "equal" },
} as const satisfies Record<string, Recognition>;
type Recognized = keyof typeof RECOGNIZED;

/** `with the first`: Mail stores both in one commit, which only happens in the same folder. */
type Import = "none" | "before" | "with the first" | "between" | "after";
type Sequence = { place: Place; recognized: Recognized; imported: Import; foundIn: Place; steps: Step[] };

const areOneMessage = (recognized: Recognized, one: Copy, other: Copy): boolean => {
  const groups: readonly (readonly Copy[])[] = RECOGNIZED[recognized].groups;
  return groups.some((group) => group.includes(one) && group.includes(other));
};
const isImportRecognized = (recognized: Recognized): boolean =>
  areOneMessage(recognized, "imported", "first") || areOneMessage(recognized, "imported", "second");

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

/** The same order once more for each text that Mail can give up on. */
const withGivenUp = (steps: Step[]): Step[][] => [
  steps,
  ...steps.flatMap((step, index) =>
    step.does === "gets its text"
      ? [steps.map((other, at): Step => (at === index ? { does: "is given up", copy: step.copy } : other))]
      : [],
  ),
];

/** The same order once more if the text of the imported copy can come together with it. */
const withTextAtArrival = (steps: Step[]): Step[][] => {
  const at = steps.findIndex(({ does, copy }, index) => does === "gets its text" && copy === "imported" && steps[index - 1]!.copy === copy);
  return at === -1
    ? [steps]
    : [steps, [...steps.slice(0, at - 1), { does: "arrives with its text", copy: "imported" }, ...steps.slice(at + 1)]];
};

/** Giving up on a text in every order takes four times as long. These are the orders that only a text could decide. */
const isPlayedWithGivenUp = ({ recognized, imported }: Pick<Sequence, "recognized" | "imported">): boolean =>
  recognized === "none, no subject" && (imported === "between" || imported === "before");

/** Where Mail finds the imported copy. Archive stands for every folder that receives mail, and the Inbox is the one where the new copy goes. */
const FOUND_IN = ["Archive", "INBOX", "Junk", "Trash"] as const;
const placesToFindIn = (place: Place, imported: Import): readonly Place[] => {
  if (imported === "none") return ["Archive"];
  return imported === "with the first" ? [place] : FOUND_IN;
};

const sequences: Sequence[] = PLACES.flatMap((place) =>
  (Object.keys(RECOGNIZED) as Recognized[]).flatMap((recognized) =>
    (["none", "before", "with the first", "between", "after"] as const)
      .filter((imported) => imported !== "with the first" || (place === "INBOX" && !isImportRecognized(recognized)))
      .flatMap((imported) =>
        ordersOf(arrivalsOf(imported), RECOGNIZED[recognized].groups)
          .flatMap((steps) => (imported === "with the first" ? [steps] : withTextAtArrival(steps)))
          .flatMap((steps) => (isPlayedWithGivenUp({ recognized, imported }) ? withGivenUp(steps) : [steps]))
          .flatMap((steps) => placesToFindIn(place, imported).map((foundIn) => ({ place, recognized, imported, foundIn, steps }))),
      ),
  ),
);

const isJunkOrTrash = (place: Place): boolean => place === "Junk" || place === "Trash";
const receivesMail = (place: Place): boolean => place !== "All" && !isJunkOrTrash(place);

/** Cases that the documentation names, each with the number of events that it promises. */
const DOCUMENTED: { reason: string; applies: (sequence: Sequence) => boolean; events: readonly number[] }[] = [
  {
    reason:
      "All Mail, then an import that Mail recognizes at once: 'If such an import consumes a pending receipt, a later move does not publish it.'",
    applies: ({ place, recognized, imported }) =>
      place === "All" &&
      imported === "between" &&
      areOneMessage(recognized, "first", "imported") &&
      areOneMessage(recognized, "first", "second"),
    events: [0],
  },
  {
    reason: "Junk or Trash, then recognized in the Inbox: 'restoring the message later does not create a receipt.'",
    applies: ({ place, recognized, imported }) =>
      isJunkOrTrash(place) &&
      areOneMessage(recognized, "first", "second") &&
      (imported === "none" || areOneMessage(recognized, "first", "imported")),
    events: [0],
  },
  {
    reason: "The same, but a merge with the imported copy can change what Mail recognizes. In doubt the event starts.",
    applies: ({ place, recognized }) => isJunkOrTrash(place) && areOneMessage(recognized, "first", "second"),
    events: [0, 1],
  },
];

/** What happened outside: a new message arrived. Was a copy of it in the mailbox before? */
const expectedEvents = (sequence: Sequence): readonly number[] => {
  const { place, recognized, imported, foundIn, steps } = sequence;
  const documented = DOCUMENTED.find(({ applies }) => applies(sequence));
  if (documented) return documented.events;
  const givenUp = steps.find(({ does }) => does === "is given up")?.copy;
  // Without a text nothing shows that two received copies are one message. Each can start an event.
  const canStartTwo = (givenUp === "first" || givenUp === "second") && receivesMail(place) && !areOneMessage(recognized, "first", "second");
  const received = canStartTwo ? [1, 2] : [1];
  if (imported !== "before") return received;
  // Until the text of the older copy is there, nothing shows that it is one, unless Mail recognized it.
  const firstText = steps.find(({ does }) => does !== "arrives")!.copy;
  const isKnown = areOneMessage(recognized, "first", "imported") && areOneMessage(recognized, "first", "second");
  return isKnown || (firstText === "imported" && !givenUp && receivesMail(foundIn)) ? [0] : [0, ...received];
};

const describeSequence = ({ place, recognized, imported, foundIn, steps }: Sequence): string =>
  `first in ${place}; recognized: ${recognized}; import: ${imported}${imported === "none" ? "" : `, in ${foundIn}`}; ${steps.map(({ does, copy }) => `${copy} ${does}`).join(", ")}`;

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
    const folders = await sql<{ id: string; stable_key: Place }[]>`
      INSERT INTO mail.folders (short_id, remote_resource_id, stable_key, name, role, sync_status)
      SELECT folder.short_id, ${resource!.id}::uuid, folder.place, folder.place, lower(folder.place), 'current'
      FROM jsonb_to_recordset(${[...PLACES, "Archive"].map((place) => ({ short_id: newShortId(), place }))}::jsonb) AS folder(short_id text, place text)
      RETURNING id, stable_key
    `;
    return { id: mailbox!.id, resourceId: resource!.id, folders: new Map(folders.map(({ id, stable_key }) => [stable_key, id])) };
  };

  beforeAll(async () => {
    await migrate();
    createAppEventTestHarness("mail", mailCapabilities);
  });

  type Played = {
    events: number;
    /** Events that name a message that is gone. */
    gone: number;
    /** Events from before the new message reached a folder that receives mail. */
    early: number;
    /** Events that only followed when Mail read a copy again, or when somebody moved the message. */
    repeated: number;
  };
  let uid = 0;
  /** Plays one sequence and returns its events. Unread mail of another one would count as a possible copy. */
  const play = async (mailbox: Mailbox, { place, recognized, foundIn, imported, steps }: Sequence): Promise<Played> => {
    uid += 1;
    const label = `order-${uid}`;
    const { groups, identity, times } = RECOGNIZED[recognized];
    const messageId = identity === "Message-ID" ? `<${label}@example.test>` : null;
    const subject = identity === "none" ? "" : `Re: ${label}`;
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
      imported: foundIn,
    };
    const ids = new Map<Copy, string>();
    /** Mail stores a copy, and returns its envelope. `known`: it reads this copy again. `folder`: somebody moved it there. */
    const arrive = async (
      db: typeof sql,
      copy: Copy,
      { folder = where[copy], known }: { folder?: Place; known?: ConnectorEnvelope } = {},
    ): Promise<ConnectorEnvelope> => {
      uid += 1;
      const group = groups.findIndex((copies) => copies.some((member) => member === copy));
      const minute = { equal: 0, "by group": group, different: ["first", "second", "imported"].indexOf(copy) }[times];
      const message: ConnectorEnvelope = known ?? {
        remoteRef: { kind: "imap", folderStableKey: folder, uidValidity: "1", uid: String(uid), modseq: null },
        providerMessageId: null,
        providerThreadId: null,
        messageId,
        inReplyTo: null,
        references: [],
        subject,
        sentAt: new Date("2026-11-01T12:00:00Z"),
        internalDate: new Date(Date.UTC(2026, 10, 1, 12, minute)),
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
        folderId: mailbox.folders.get(folder)!,
        message,
        // The first reading of a folder and catching up on one both store a copy this way.
        captureWorkflowTriggers: copy !== "imported",
      });
      ids.set(copy, id);
      return message;
    };
    const arriveWithText = async (copy: Copy): Promise<void> => {
      const mimeStructure = { type: "text/plain", part: "1", size: source.length };
      const text = await readMessageText({ source: Readable.from([source]), mimeStructure });
      await sql.begin(async (tx) => {
        const { internalDate } = await arrive(tx, copy);
        await storeArrivalTexts(tx, { mailboxId: mailbox.id, messages: [{ id: ids.get(copy)!, internalDate, text }] });
      });
      await startWaitingReceivedEvents(mailbox.id);
    };
    /** Loads the text of a message, unless it is there or the message was merged away. */
    const load = async (id: string): Promise<void> => {
      const [missing] = await sql`SELECT 1 FROM mail.message_contents WHERE id = ${id}::uuid AND hydration_status = 'envelope'`;
      if (missing) await hydrateMessageFromSource({ messageId: id, source: Readable.from([source]) });
    };
    const giveUp = async (id: string): Promise<void> => {
      await sql`UPDATE mail.message_contents SET hydration_status = 'failed', hydration_attempt = 5 WHERE id = ${id}::uuid AND hydration_status = 'envelope'`;
      await startWaitingReceivedEvents(mailbox.id);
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
    const count = async (): Promise<{ events: number; gone: number }> => {
      await noteNames();
      const [result] = await sql<{ events: number; gone: number }[]>`
        SELECT count(*)::int AS events,
          count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM mail.message_contents message WHERE message.short_id = payload->'subject'->>'id'))::int AS gone
        FROM events.outbox
        WHERE app_id = 'mail' AND kind = 'event' AND payload->'subject'->>'id' IN (SELECT jsonb_array_elements_text(${[...shortIds]}::jsonb))
      `;
      return result!;
    };
    let early = 0;
    let received: ConnectorEnvelope | undefined;
    for (const { does, copy } of steps) {
      if (does === "gets its text") await load(ids.get(copy)!);
      else if (does === "is given up") await giveUp(ids.get(copy)!);
      else if (does === "arrives with its text") await arriveWithText(copy);
      else if (copy === "second") {
        if (!receivesMail(place)) early = (await count()).events;
        received = await sql.begin((tx) => arrive(tx, copy));
      } else if (imported === "with the first" && copy === "imported")
        await sql.begin(async (tx) => {
          await arrive(tx, "imported");
          await arrive(tx, "first");
        });
      else if (!(imported === "with the first" && copy === "first")) await sql.begin((tx) => arrive(tx, copy));
      await noteNames();
    }
    // A merge can change what Mail recognizes. Then a copy has a message of its own after all.
    for (const id of seen) await load(id);
    const played = await count();
    // With all texts there, Mail knows every further copy of a message whose event has started.
    if (!received || played.events === 0 || steps.some(({ does }) => does === "is given up")) return { ...played, early, repeated: 0 };
    await sql.begin((tx) => arrive(tx, "second", { known: received }));
    await sql.begin((tx) => arrive(tx, "second", { folder: "Archive" }));
    await load(ids.get("second")!);
    const again = await count();
    return { events: again.events, gone: played.gone + again.gone, early, repeated: again.events - played.events };
  };

  test("a new message starts one event, unless a copy of it was in the mailbox before", async () => {
    const wrong: string[] = [];
    const waiting = [...sequences];
    await Promise.all(
      Array.from({ length: 8 }, async () => {
        for (let sequence = waiting.shift(); sequence; sequence = waiting.shift()) {
          const { events, gone, early, repeated } = await play(await createMailbox(), sequence);
          const expected = expectedEvents(sequence);
          if (!expected.includes(events) || gone > 0 || early > 0 || repeated > 0)
            wrong.push(
              `${describeSequence(sequence)}: ${events} events, ${gone} of them name no message, ${early} early, ${repeated} repeated, expected ${expected.join(" or ")}`,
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
  }, 600_000);

  test("a message that Mail gave up on starts no event for old mail that Mail finds later", async () => {
    const found: Step[] = [
      { does: "arrives", copy: "imported" },
      { does: "gets its text", copy: "imported" },
    ];
    const steps: Step[] = [{ does: "arrives", copy: "first" }, { does: "is given up", copy: "first" }, ...found, ...found, ...found];
    for (const place of ["All", "Junk", "Trash"] as const)
      expect({
        place,
        ...(await play(await createMailbox(), { place, recognized: "none, no subject", imported: "after", foundIn: "Archive", steps })),
      }).toEqual({
        place,
        events: 0,
        gone: 0,
        early: 0,
        repeated: 0,
      });
  });

  test("a new message starts its event also among hundreds of messages that Mail gave up on", async () => {
    const mailbox = await createMailbox();
    await sql`
      INSERT INTO mail.message_contents (mailbox_id, short_id, subject, normalized_subject, internal_date, size_bytes, content_hash, hydration_status, hydration_attempt)
      SELECT ${mailbox.id}::uuid, short_id, '', '', '2026-10-01T12:00:00Z', 1, repeat(md5(short_id), 2), 'failed', 5
      FROM jsonb_array_elements_text(${Array.from({ length: 250 }, () => newShortId())}::jsonb) AS short_id
    `;
    const steps: Step[] = [
      { does: "arrives", copy: "first" },
      { does: "is given up", copy: "first" },
      { does: "arrives", copy: "imported" },
      { does: "arrives", copy: "second" },
      { does: "gets its text", copy: "imported" },
      { does: "gets its text", copy: "second" },
    ];
    expect(await play(mailbox, { place: "All", recognized: "none, no subject", imported: "between", foundIn: "Archive", steps })).toEqual({
      events: 1,
      gone: 0,
      early: 0,
      repeated: 0,
    });
  });
});
