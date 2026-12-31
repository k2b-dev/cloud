import { expect } from "bun:test";
import type { Locator } from "playwright";

/**
 * Random walks through the field of a chat, for the phone and the computer. Each walk writes, records, attaches, quotes,
 * sends and leaves, while another device writes as well and at most one request is slow, lost or refused. The seed alone
 * decides the steps. The walk ends with every word in exactly one place.
 *
 * `DRAFT_WALK=<seed>` plays a single one, `DRAFT_WALK=<step>,<step>…` plays these steps.
 */

/** `hold`: the request waits before the server. `slow`: the server has it, its answer waits. `lose`: its answer never comes. */
const FAULTS = ["hold", "slow", "lose", "refuse"] as const;
export type Fault = (typeof FAULTS)[number];
export type Request = "Save" | "Insert" | "Send" | "Upload" | "TakeBack";
type Side = "phone" | "computer";

const SPOKEN = "Verschick sie an alle.";
export const recordingOf = (operationId: string) => ({
  id: "d1",
  sourcePath: "/Aufnahme.wav",
  operationId,
  status: "succeeded",
  disposition: "pending",
  text: SPOKEN,
});

/** Writes behind what the field shows at this moment, as a person does. Filling it would replace what just arrived there. */
const writeBehind = async (field: Locator, text: string) => {
  await field.evaluate((area: HTMLTextAreaElement) => {
    area.focus();
    area.setSelectionRange(area.value.length, area.value.length);
  });
  await field.page().keyboard.insertText(text);
};

/** What the person sees and what the server holds. */
export type Seen = {
  field: string;
  stored: string;
  /** Messages that the server took. */
  sent: string[];
  /** Messages in the queue. */
  queue: string[];
  /** Messages in the chat with "Send again". */
  unsent: string[];
  /** The card with both texts. */
  card: boolean;
  /** The page says that something is not stored, not sent or not confirmed. */
  notice: boolean;
  /** The recording still offers to be inserted. */
  recording: boolean;
};

/** A step answers false when the page does not offer it now. */
export type Device = {
  read: () => Promise<Seen>;
  field: Locator;
  /** Another device stores this text, and the page hears of it. */
  other: (text: string, quote: boolean) => Promise<unknown>;
  fault: (fault: Fault, request: Request) => Promise<unknown>;
  /** Whether the request of the fault was made. */
  reached: () => Promise<boolean>;
  release: () => Promise<unknown>;
  /** Lets the page's next three seconds pass, in which a field saves itself. */
  wait: () => Promise<unknown>;
  settle: () => Promise<unknown>;
  steps: Record<
    "photo" | "removePhoto" | "quote" | "removeQuote" | "record" | "insert" | "send" | "again" | "confirm" | "leave" | "takeBack",
    () => Promise<boolean>
  >;
};

const randomOf = (seed: number) => {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value ^= value + Math.imul(value ^ (value >>> 7), 61 | value);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
  return <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!;
};

/** The steps of a seed. After a fault, the walk releases it, writes once more and gives the page time to save. */
const stepsOf = (seed: number, side: Side): string[] => {
  const pick = randomOf(seed);
  const fault = pick(FAULTS);
  const slow = pick(["hold", "slow"] as const);
  const start = pick([["type"], ["type"], ["type", "wait"], ["quote", "append"]]);
  const during = () => pick([["append"], ["append", "wait"], ["append"], ["photo"], ["other"], ["append", "removeQuote"]]);
  const family = pick(["record", "record", "save", "send", "leave", side === "phone" ? "record" : "takeBack"]);
  const end = ["release", "wait"];
  switch (family) {
    case "record":
      return pick([
        [...start, `${slow}Save`, "record", ...during(), ...end, "insert", "wait"],
        [...start, `${fault}Insert`, "record", ...during(), ...end, "insert", "wait"],
        [...start, `${fault}Save`, "record", ...end, "insert", "append", "wait"],
        [...start, "holdUpload", "photo", "record", ...end, "insert", "wait"],
      ]);
    case "save":
      return pick([
        [...start, "append", `${fault}Save`, "wait", ...during(), ...during(), ...end, "append", "wait"],
        [...start, "holdUpload", "photo", "append", "wait", "removePhoto", ...end],
      ]);
    case "send":
      return pick([
        [...start, "append", `${slow}Save`, "wait", "send", ...pick([[], ["other"], ["append"]]), ...end, "again", "wait"],
        [...start, `${fault}Send`, "send", ...pick([[], ["append"]]), ...end, "confirm", "again", "wait"],
        [...start, "holdUpload", "photo", "send", ...pick([[], ["append"], ["other"]]), ...end, "again", "wait"],
      ]);
    case "takeBack":
      return pick([
        ["type", `${slow}Save`, "takeBack", ...during(), ...end, "wait"],
        [...start, `${slow}TakeBack`, "takeBack", ...during(), ...end, "wait"],
        [...start, `${fault}TakeBack`, "takeBack", ...end, "append", "wait"],
      ]);
    default:
      return [...start, "append", `${slow}Save`, "wait", ...during(), "leave", ...end, "append", "wait"];
  }
};

const wordsIn = (text: string) => text.match(/[WO]\d+x/g) ?? [];
const count = (text: string, part: string) => text.split(part).length - 1;

export const walk = async (device: Device, steps: readonly string[]) => {
  /** Words that must still be somewhere: nobody replaced them. */
  const expected = new Set<string>();
  /** Words of messages that the person sent. Whatever becomes of the draft, the message must keep them. */
  const inMessages = new Set<string>();
  const done: string[] = [];
  let next = 0;
  let others = false;
  let spoken = false;
  let fault: string | undefined;
  await device.settle();
  let seen = await device.read();
  for (const word of [seen.field, ...seen.queue].flatMap(wordsIn)) expected.add(word);
  const waiting = seen.queue.length;
  /** What the other device writes takes the place of the stored text there: the person saw it and replaced it. */
  const other = async (quote: boolean) => {
    for (const word of wordsIn(seen.stored)) if (!inMessages.has(word)) expected.delete(word);
    if (seen.stored.includes(SPOKEN)) spoken = false;
    others = true;
    expected.add(`O${++next}x`);
    await device.other(`O${next}x`, quote);
    return true;
  };
  const play = async (step: string): Promise<boolean> => {
    const failing = /^(hold|slow|lose|refuse)(\w+)$/.exec(step);
    if (failing) {
      if (fault) throw new Error("A walk has one fault at most.");
      fault = step;
      await device.fault(failing[1] as Fault, failing[2] as Request);
      return true;
    }
    switch (step) {
      case "type":
      case "append":
        // Nobody can write while the page asks whether a message arrived.
        if (!(await device.field.isEditable())) return false;
        expected.add(`W${++next}x`);
        await writeBehind(device.field, `W${next}x`);
        return true;
      case "other":
        return other(false);
      case "wait":
        await device.wait();
        return true;
      case "release":
        await device.release();
        return true;
      case "quote":
        // Only the computer quotes a passage. On the phone a quote comes with a text of the computer.
        return (await device.steps.quote()) || other(true);
      case "record":
        spoken = true;
        return device.steps.record();
      case "send":
        if (seen.card || !(await device.steps.send())) return false;
        for (const word of wordsIn(seen.field)) inMessages.add(word);
        return true;
      default: {
        const run = device.steps[step as keyof Device["steps"]];
        if (!run) throw new Error(`Unknown step ${step}`);
        return run();
      }
    }
  };
  try {
    for (const step of steps) {
      if (!(await play(step))) continue;
      done.push(step);
      await device.settle();
      seen = await device.read();
    }
    await device.wait();
    seen = await device.read();
    if (fault) expect(await device.reached(), `${fault} was reached`).toBe(true);

    const problems: string[] = [];
    for (const word of expected) {
      const drafts = [seen.field, seen.stored].some((text) => text.includes(word)) ? 1 : 0;
      const places = drafts + [...seen.sent, ...seen.queue, ...seen.unsent].filter((text) => text.includes(word)).length;
      if (!places) problems.push(`${word} is lost`);
      if (places > 1 && !seen.notice) problems.push(`${word} is in ${places} places`);
      if ([seen.field, seen.stored, ...seen.sent, ...seen.queue, ...seen.unsent].some((text) => count(text, word) > 1))
        problems.push(`${word} is doubled`);
    }
    // After a lost answer the page cannot know who changed the stored text, and shows both.
    if (seen.card && !others && !fault?.startsWith("lose")) problems.push("the page blames another device that wrote nothing");
    if (!seen.card && !seen.notice && seen.field.trim() !== seen.stored.trim()) problems.push("the field is not stored");
    const inserted = Math.max(count(seen.field, SPOKEN), count(seen.stored, SPOKEN));
    if (spoken && !inserted && !seen.recording) problems.push("the recording is lost");
    if (inserted > 1) problems.push("the recording is inserted twice");
    const went = seen.sent.length + Math.max(0, seen.queue.length - waiting);
    if (went > done.filter((step) => step === "send").length) problems.push("a message went out that nobody sent");
    expect(problems).toEqual([]);
  } catch (error) {
    throw new Error(`Steps: ${done.join(",")} of ${steps.join(",")}\nAt the end: ${JSON.stringify(seen)}`, { cause: error });
  }
};

/** The walks to play: the given seeds, or the one of `DRAFT_WALK`. */
export const walksOf = (side: Side, seeds: readonly number[]): Array<{ name: string; steps: string[] }> => {
  const wanted = process.env.DRAFT_WALK?.trim();
  if (wanted && !/^\d+$/.test(wanted)) return [{ name: "the given steps", steps: wanted.split(",") }];
  return (wanted ? [Number(wanted)] : seeds).map((seed) => ({ name: `seed ${seed}`, steps: stepsOf(seed, side) }));
};
