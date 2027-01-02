import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { createSignal, Show } from "solid-js";
import { render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../../packages/ui/test/dom";
import { randomOf } from "./draft-walk.test-fixture";

// The microphone hears a short sound at once.
mock.module("./audio-recorder", () => ({
  startAudioRecording: async () => ({ stop: async () => new Blob(["sound"], { type: "audio/wav" }), discard: () => {} }),
}));
const bootstrap = createDomTestHarness();
const { LocaleProvider } = await import("@k2b/ui");
const { createAssistantDictation } = await import("./assistant-dictation");
const { createAssistantLiveHub } = await import("./assistant-live");
const { audioMessages } = await import("./audio-messages");
await bootstrap.cleanup();

const { t } = audioMessages.resolve(["en"]);
const CHAT = "chat01";
const OTHER_CHAT = "chat02";
/** What can fail without a network. `answer`: Core has the upload, and only its answer gets lost. */
const FAULTS = ["list", "upload", "answer", "discard", "action", "apply"] as const;
type Fault = (typeof FAULTS)[number];
type Row = { chat: string; id: string; operationId: string; status: string; disposition: string };

/** Core with the rules that matter here: one recording waits at a time, and a repeated operation gets its first answer. */
const createCore = () => {
  const rows: Row[] = [];
  const discarded = new Set<string>();
  const broken = new Set<Fault>();
  let gone = false;
  const waitingIn = (chat: string) => rows.find((row) => row.chat === chat && row.disposition === "pending");
  const json = (body: unknown, status = 200) => Response.json(body, { status });
  const answer = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const [, chat = "", rest = ""] = /\/conversations\/(\w+)\/dictations\/?([^?]*)/.exec(String(input)) ?? [];
    const [id, deed] = rest.split("/");
    const kind: Fault = id === "discard" ? "discard" : deed ? (deed as Fault) : init?.method === "POST" ? "upload" : "list";
    if (broken.has(kind)) throw new TypeError("Failed to fetch");
    if (gone && chat === CHAT) return json({}, 404);
    if (kind === "upload") {
      const operationId = String((init!.body as FormData).get("operationId"));
      let row = rows.find((row) => row.operationId === operationId);
      if (!row) {
        if (discarded.has(operationId) || waitingIn(chat)) return json({}, 409);
        row = { chat, id: `r${rows.length}`, operationId, status: "queued", disposition: "pending" };
        rows.push(row);
      }
      if (broken.has("answer")) throw new TypeError("Failed to fetch");
      return json(row);
    }
    if (kind === "discard") {
      const { operationId } = JSON.parse(String(init!.body));
      const row = rows.find((row) => row.operationId === operationId);
      if (row?.disposition === "applied") return json({ disposition: "applied" });
      discarded.add(operationId);
      if (row) row.disposition = "discarded";
      return json({ disposition: "discarded" });
    }
    const row = rows.find((row) => row.id === id);
    if (kind === "action") {
      if (row?.status === "failed") row.status = "queued";
      return json({});
    }
    if (kind === "apply") {
      if (row?.disposition === "pending") row.disposition = "applied";
      return json({ disposition: row?.disposition });
    }
    if (id) return row ? json(row) : json({}, 404);
    const waiting = waitingIn(chat);
    return json({ items: waiting ? [waiting] : [], nextCursor: null });
  };
  const remove = () => {
    gone = true;
  };
  return { rows, broken, answer, waitingIn, remove, isGone: () => gone };
};

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** The recorder as both pages show it. The person uses only what stands there. */
const open = () => {
  const dom = createDomTestHarness();
  cleanups.push(dom.cleanup);
  const core = createCore();
  const nativeFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(core.answer, { preconnect: nativeFetch.preconnect });
  cleanups.push(() => {
    globalThis.fetch = nativeFetch;
  });
  const [chat, setChat] = createSignal(CHAT);
  const live = createAssistantLiveHub();
  let recorder!: ReturnType<typeof createAssistantDictation>;
  const Page = () => {
    recorder = createAssistantDictation({
      configured: () => true,
      key: chat,
      target: chat,
      ensureTarget: async () => ({ key: chat(), target: chat() }),
      generation: () => 0,
      live,
      apply: async (_key, target, { id }) => {
        const response = await fetch(`/api/ai/conversations/${target}/dictations/${id}/apply`, { method: "POST" });
        return response.ok && (await response.json()).disposition === "applied";
      },
    });
    return (
      <>
        <Show when={recorder.recording()}>
          <recorder.RecordingFooter />
        </Show>
        <recorder.Control />
        <recorder.Status />
      </>
    );
  };
  cleanups.push(
    render(
      () => (
        <LocaleProvider locale="en">
          <Page />
        </LocaleProvider>
      ),
      dom.root,
    ),
  );
  const settle = async () => {
    for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setTimeout(resolve));
  };
  const press = (selector: string, name: string) => {
    const button = [...dom.document.querySelectorAll<HTMLButtonElement>(selector)].find(
      (one) => (one.getAttribute("aria-label") ?? one.textContent)?.trim() === name && !one.disabled,
    );
    button?.click();
    return Boolean(button);
  };
  const choose = async (name: string) => {
    if (!press(".assistant-dictation-error", t.retry)) return false;
    await settle();
    if (press('[role="menuitem"]', name)) return true;
    // Closes the menu, which does not offer it.
    press(".assistant-dictation-error", t.retry);
    return false;
  };
  const news = () => live.recordingsChanged(null).catch(() => undefined);
  const steps: Record<string, () => unknown> = {
    record: () => press(".assistant-dictation-control", t.dictate),
    stop: () => press(".assistant-recording-footer button", t.stop),
    retry: () => choose(t.retry),
    insert: () => press(".assistant-dictation-ready button", t.insert),
    discard: async () =>
      press(".assistant-recording-footer button", t.discardDictation) ||
      press(".assistant-dictation-ready button", t.discard) ||
      press(".assistant-dictation-control", t.discardDictation) ||
      (await choose(t.discardDictation)),
    news,
    leave: () => setChat((current) => (current === CHAT ? OTHER_CHAT : CHAT)),
    mend: () => core.broken.clear(),
    remove: core.remove,
  };
  for (const fault of FAULTS) steps[`break ${fault}`] = () => core.broken.add(fault);
  for (const status of ["succeeded", "failed"]) {
    steps[status] = () => {
      for (const row of core.rows) if (row.status === "queued") row.status = status;
      return news();
    };
    steps[`elsewhere ${status}`] = () => {
      if (!core.waitingIn(CHAT))
        core.rows.push({ chat: CHAT, id: `r${core.rows.length}`, operationId: crypto.randomUUID(), status, disposition: "pending" });
      return news();
    };
  }
  for (const disposition of ["applied", "discarded"])
    steps[`elsewhere ${disposition}`] = () => {
      const row = core.waitingIn(CHAT);
      if (row) row.disposition = disposition;
      return news();
    };
  return {
    core,
    recorder,
    play: async (step: string) => {
      const used = await steps[step]!();
      await settle();
      return used !== false;
    },
  };
};
type Opened = ReturnType<typeof open>;

/** Nothing holds the microphone back without saying so: a sound that is still here always comes with a way out. */
const expectWayOut = ({ recorder }: Opened) => {
  if (!recorder.busy() && !recorder.problem() && !recorder.pendingResult()) expect(recorder.hasLocalAudio()).toBe(false);
};

/** The network is back. The person uses what the page offers until they can record again, and that recording arrives. */
const expectNextRecording = async (page: Opened) => {
  const { core, recorder, play } = page;
  await play("mend");
  await play("news");
  for (let turn = 0, tries = 0; turn < 20 && !(await play("record")); turn++) {
    await play("succeeded");
    if (await play("stop")) continue;
    // What did not help three times helps no more.
    if (tries++ < 3 && ((await play("insert")) || (await play("retry")))) continue;
    tries = 0;
    // A chat that is gone offers nothing more once its recording is, so the person opens another one.
    if (!(await play("discard")) && core.isGone()) await play("leave");
  }
  expect(recorder.problem()).toBeNull();
  expect(recorder.recording()).toBe(true);
  const before = core.rows.length;
  await play("stop");
  expect(core.rows.length).toBe(before + 1);
  await play("succeeded");
  expect(core.rows.at(-1)!.disposition).toBe("applied");
};

const walk = async (steps: readonly string[]) => {
  const page = open();
  await page.play("news");
  const done: string[] = [];
  try {
    for (const step of steps) {
      if (await page.play(step)) done.push(step);
      expectWayOut(page);
    }
    await expectNextRecording(page);
  } catch (error) {
    throw new Error(`Steps: ${done.join(",")} of ${steps.join(",")}`, { cause: error });
  }
};

describe("A recording always has a way out", () => {
  test("a transcription that failed is offered again when its next try finds no network", async () => {
    const page = open();
    for (const step of ["record", "stop", "failed"]) await page.play(step);
    expect(page.recorder.problem()).toBe(t.failed);
    await page.play("break list");
    await page.play("retry");
    expect(page.recorder.problem()).toBe(t.statusFailed);
    page.core.rows[0]!.status = "failed";
    await page.play("mend");
    await page.play("news");
    expect(page.recorder.problem()).toBe(t.failed);
    await expectNextRecording(page);
  });
  test("a discard that failed is offered again after the list was read", async () => {
    const page = open();
    for (const step of ["record", "stop", "break list", "news", "break discard", "discard"]) await page.play(step);
    expect(page.recorder.problem()).toBe(t.statusFailed);
    await page.play("mend");
    await page.play("news");
    expect(page.recorder.problem()).toBe(t.discardFailed);
    await page.play("retry");
    expect(page.recorder.problem()).toBeNull();
    expect(page.core.rows[0]!.disposition).toBe("discarded");
    await expectNextRecording(page);
  });
  test("a recording of a chat that is gone can be discarded", async () => {
    const page = open();
    for (const step of ["record", "remove", "stop", "break discard", "discard"]) await page.play(step);
    expect(page.recorder.hasLocalAudio()).toBe(true);
    expect(page.recorder.problem()).toBe(t.discardFailed);
    await page.play("mend");
    await page.play("retry");
    expect(page.recorder.hasLocalAudio()).toBe(false);
    await page.play("leave");
    await expectNextRecording(page);
  });

  test("a person who loses the chat while they speak keeps what they said, and can save or discard it", async () => {
    const page = open();
    const written: Blob[] = [];
    const address = spyOn(URL, "createObjectURL").mockImplementation((blob) => {
      written.push(blob as Blob);
      return "blob:recording";
    });
    cleanups.push(() => address.mockRestore());
    await page.play("record");
    expect(page.recorder.recording()).toBe(true);
    expect(page.recorder.unsent()).toBeNull();

    await page.play("remove");
    await page.recorder.stopRecording();

    expect(page.core.rows).toEqual([]);
    page.recorder.unsent()!.save();
    expect(await written[0]!.text()).toBe("sound");
    // Saving is not the end of it: the person still has it here until they discard it.
    page.recorder.unsent()!.discard();
    await page.play("news");
    expect(page.recorder.unsent()).toBeNull();
    expect(page.recorder.hasLocalAudio()).toBe(false);
    await page.play("leave");
    await expectNextRecording(page);
  });

  /** `DICTATION_WALK=<seed>` plays a single one. */
  const wanted = process.env.DICTATION_WALK?.trim();
  const SEEDS = 60;
  for (const seed of wanted ? [Number(wanted)] : Array.from({ length: SEEDS }, (_, index) => index))
    test(`random steps end with a new recording: seed ${seed}`, async () => {
      const pick = randomOf(seed);
      const usual = ["record", "record", "stop", "stop", "retry", "retry", "insert", "discard", "discard", "news", "leave", "mend", "mend"];
      const work = ["succeeded", "failed", "elsewhere succeeded", "elsewhere failed", "elsewhere applied", "elsewhere discarded"];
      const faults = FAULTS.map((fault) => `break ${fault}`);
      const steps = Array.from({ length: 16 }, () => pick(pick([usual, usual, work, faults])));
      // In some walks somebody deletes the chat in between.
      if (pick([true, false, false, false])) steps.splice(pick([4, 8, 12]), 0, "remove");
      await walk(["record", ...steps]);
    }, 20_000);
});
