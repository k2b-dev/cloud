import { afterAll, beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import type { Browser, CDPSession, Page, Route } from "playwright";
import { browserName, launchBrowser, pageErrors, settled, viewTransitionEnded } from "../../../ui/test/browser";
import { MAIL_V2_NOW } from "./mail-v2.browser-clock";
import { mailV2Page, waitForMailV2 } from "./mail-v2-ready.test-fixture";

// The mailbox's search on a phone (390 px, touch), as a person types into it while the mailbox answers late: the
// field keeps its focus, its element, its words and the caret where the person typed, after every key, while a search
// the field sent is on its way, when answers come out of order, while live mail streams into the list, and with an
// input method composing. Another route (Back, a folder) still brings its own words.
setSystemTime(new Date(MAIL_V2_NOW));
const { startMailV2Server, MAIL_V2_PATH } = await import("./mail-v2.browser-server");

const FIELD = '.k2-ws-main > [data-slot="head"] input[type="search"]';

let server: Awaited<ReturnType<typeof startMailV2Server>>;
let browser: Browser;
beforeAll(async () => {
  server = await startMailV2Server({ now: () => Date.parse(MAIL_V2_NOW) });
  browser = await launchBrowser();
}, 180_000);
afterAll(async () => {
  await browser?.close();
  await server?.stop();
});

/** Pins only the page's Date to the server's frozen instant, so SSR and hydration name the same day (timers run). */
const pinPageClock = (at: number) => {
  const RealDate = Date;
  const offset = at - RealDate.now(); // real clock: the page's distance to the pinned instant
  class PinnedDate extends RealDate {
    constructor(...args: ConstructorParameters<DateConstructor> | []) {
      if (args.length === 0)
        super(RealDate.now() + offset); // real clock: flows from the pinned instant
      else super(...(args as ConstructorParameters<DateConstructor>));
    }
    static override now() {
      return RealDate.now() + offset; // real clock: flows from the pinned instant
    }
  }
  globalThis.Date = PinnedDate as DateConstructor;
};

/** Cloud's shell marks a signed-in v2 page's content as the phone bar's search host; this fixture's frame does not. */
const markSearchHost = () => {
  const mark = () => document.querySelector("main[data-k2-host-navigation]")?.setAttribute("data-k2-host-search", "");
  new MutationObserver(mark).observe(document, { childList: true, subtree: true });
};

type Phone = {
  page: Page;
  errors: string[];
  /** The `href` of each list the page asked the mailbox for, in order. */
  asked: string[];
  /** How long the mailbox takes for the next answers (ms), one entry per request; later requests answer at once. */
  delays: number[];
  /** Resolves when every answer the mailbox still owes has been sent. */
  answered: () => Promise<void>;
  cdp?: CDPSession;
};

const openPhone = async (path = MAIL_V2_PATH): Promise<Phone> => {
  const page = await mailV2Page(browser, server, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const errors = pageErrors(page);
  const asked: string[] = [];
  const delays: number[] = [];
  const owed = new Set<Promise<void>>();
  await page.addInitScript(pinPageClock, Date.parse(MAIL_V2_NOW));
  await page.addInitScript(markSearchHost);
  await page.route(/\/workspace-(route|list)\?/, (route: Route) => {
    asked.push(new URL(route.request().url()).searchParams.get("href") ?? "");
    const delay = delays.shift() ?? 0;
    const answer = (async () => {
      // an aborted request (a newer search superseded it) has no one left to answer
      const response = await route.fetch().catch(() => null);
      if (!response) return;
      await new Promise((resolve) => setTimeout(resolve, delay));
      await route.fulfill({ response }).catch(() => undefined);
    })();
    owed.add(answer);
    void answer.finally(() => owed.delete(answer));
  });
  await page.goto(`${server.url}${path}`);
  await waitForMailV2(page);
  const phone: Phone = {
    page,
    errors,
    asked,
    delays,
    answered: async () => {
      while (owed.size > 0) await Promise.all([...owed]);
    },
  };
  if (browserName === "chromium") {
    // a mid-range phone: four times slower than the test machine
    phone.cdp = await page.context().newCDPSession(page);
    await phone.cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  }
  return phone;
};

/**
 * Opens the head's search as the phone bar's search button does (`openPageSearch` focuses it: folded away on the
 * phone, the field takes no tap of its own) and remembers its element and every blur.
 */
const tapField = async ({ page }: Phone) => {
  await page.evaluate((selector) => document.querySelector<HTMLInputElement>(selector)!.focus(), FIELD);
  await page.waitForFunction((selector) => document.activeElement === document.querySelector(selector), FIELD);
  await page.evaluate((selector) => {
    const input = document.querySelector<HTMLInputElement>(selector)!;
    const probe = { input, blurs: [] as string[] };
    input.addEventListener("blur", (event) => {
      const to = (event as FocusEvent).relatedTarget;
      probe.blurs.push(to instanceof Element ? to.outerHTML.slice(0, 120) : String(to));
    });
    Object.assign(window, { searchProbe: probe });
  }, FIELD);
};

type FieldState = {
  focused: boolean;
  same: boolean;
  connected: boolean;
  value: string;
  start: number | null;
  end: number | null;
  blurs: string[];
};
const fieldState = (page: Page): Promise<FieldState> =>
  page.evaluate((selector) => {
    const { input, blurs } = (window as unknown as { searchProbe: { input: HTMLInputElement; blurs: string[] } }).searchProbe;
    return {
      focused: document.activeElement === input,
      same: document.querySelector(selector) === input,
      connected: input.isConnected,
      value: input.value,
      start: input.selectionStart,
      end: input.selectionEnd,
      blurs: [...blurs],
    };
  }, FIELD);

/** What the person typed so far and where the caret must be. */
type Typed = { value: string; caret: number };

/** The field holds exactly what the person typed, the caret where they typed, the focus, and is the same element. */
const expectTyped = async (page: Page, typed: Typed, step: string) => {
  const state = await fieldState(page);
  expect({ step, ...state }).toEqual({
    step,
    focused: true,
    same: true,
    connected: true,
    value: typed.value,
    start: typed.caret,
    end: typed.caret,
    blurs: [],
  });
};

/** Types `text` key by key at the caret; after every key the field must hold it. `pause` is the gap after each key. */
const typeKeys = async (phone: Phone, typed: Typed, text: string, pause: (index: number) => number) => {
  for (const [index, key] of [...text].entries()) {
    await phone.page.keyboard.type(key);
    typed.value = typed.value.slice(0, typed.caret) + key + typed.value.slice(typed.caret);
    typed.caret += 1;
    await expectTyped(phone.page, typed, `after "${key}" (${typed.value})`);
    await phone.page.waitForTimeout(pause(index));
  }
};

/** Puts the caret at `at`, as a tap between two letters does. */
const placeCaret = async (phone: Phone, typed: Typed, at: number) => {
  await phone.page.evaluate(
    ([selector, position]) =>
      document.querySelector<HTMLInputElement>(selector as string)!.setSelectionRange(position as number, position as number),
    [FIELD, at] as const,
  );
  typed.caret = at;
  await expectTyped(phone.page, typed, `caret placed at ${at}`);
};

/** Faster and slower than a person who pauses; around the time a search takes to answer. */
const mixedPauses = (index: number) => [40, 90, 350, 60, 480, 120, 30, 700][index % 8]!;

/** Waits until the page shows the search for `query` and nothing is owed anymore. */
const landed = async (phone: Phone, query: string) => {
  await phone.page.waitForURL((url) => url.searchParams.get("q") === query);
  await phone.answered();
  await settled(phone.page);
  await viewTransitionEnded(phone.page);
};

const finish = async (phone: Phone) => {
  try {
    expect(phone.errors).toEqual([]);
  } finally {
    await phone.cdp?.detach().catch(() => undefined);
    await phone.page.close();
  }
};

describe("Mail's search on a phone", () => {
  test("typing faster and slower than a search answers, also between two letters, while new mail streams in", async () => {
    const phone = await openPhone();
    try {
      await tapField(phone);
      const typed: Typed = { value: "", caret: 0 };
      await typeKeys(phone, typed, "Angbot", mixedPauses);
      // new mail arrives while the person types: the list reloads under the field
      server.arrive();
      await placeCaret(phone, typed, 3);
      await typeKeys(phone, typed, "e", () => 60);
      server.arrive();
      await placeCaret(phone, typed, typed.value.length);
      await typeKeys(phone, typed, " Holz", mixedPauses);
      await phone.answered();
      await settled(phone.page);
      await expectTyped(phone.page, typed, "after the live mail was shown");
    } finally {
      await finish(phone);
    }
  }, 90_000);

  test("words typed while the field's own search is on its way stay, with the caret where the person typed", async () => {
    const phone = await openPhone();
    try {
      await tapField(phone);
      const typed: Typed = { value: "", caret: 0 };
      await typeKeys(phone, typed, "Angebot", () => 40);
      // the search answers late: the person goes on typing meanwhile, also between two letters
      phone.delays.push(1_500);
      await phone.page.keyboard.press("Enter");
      await typeKeys(phone, typed, " Ho", () => 80);
      await placeCaret(phone, typed, 2);
      await typeKeys(phone, typed, "x", () => 0);
      await landed(phone, "Angebot");
      await expectTyped(phone.page, typed, "after the search for Angebot was shown");
      await typeKeys(phone, typed, "y", () => 0);
    } finally {
      await finish(phone);
    }
  }, 90_000);

  test("answers out of order: the older search answers last, and neither takes the words typed since", async () => {
    const phone = await openPhone();
    try {
      await tapField(phone);
      const typed: Typed = { value: "", caret: 0 };
      await typeKeys(phone, typed, "Ang", () => 40);
      phone.delays.push(2_000);
      await phone.page.keyboard.press("Enter");
      await typeKeys(phone, typed, "ebot", () => 60);
      phone.delays.push(300);
      await phone.page.keyboard.press("Enter");
      await typeKeys(phone, typed, " Ho", mixedPauses);
      await landed(phone, "Angebot");
      await expectTyped(phone.page, typed, "after both answers");
      expect(new URL(phone.page.url()).searchParams.get("q")).toBe("Angebot");
    } finally {
      await finish(phone);
    }
  }, 90_000);

  test("Escape keeps the words; emptied and sent, the field shows the list again; Back brings the search back", async () => {
    const phone = await openPhone();
    try {
      await tapField(phone);
      const typed: Typed = { value: "", caret: 0 };
      await typeKeys(phone, typed, "Angebot", () => 40);
      await phone.page.keyboard.press("Enter");
      await landed(phone, "Angebot");
      await expectTyped(phone.page, typed, "after the search was shown");
      // Escape on the phone leaves the head's search and keeps its words (v2's head search)
      await phone.page.keyboard.press("Escape");
      expect(await phone.page.locator(FIELD).inputValue()).toBe("Angebot");
      expect(new URL(phone.page.url()).searchParams.get("q")).toBe("Angebot");
      await tapField(phone);
      typed.caret = typed.value.length;
      // emptied key by key and sent: the list without a search, the field empty, still in hand
      for (let left = typed.value.length; left > 0; left--) {
        await phone.page.keyboard.press("Backspace");
        typed.value = typed.value.slice(0, -1);
        typed.caret -= 1;
        await expectTyped(phone.page, typed, `after Backspace (${typed.value})`);
      }
      phone.delays.push(800);
      await phone.page.keyboard.press("Enter");
      await typeKeys(phone, typed, "R", () => 0);
      await phone.page.waitForURL((url) => !url.searchParams.has("q"));
      await phone.answered();
      await settled(phone.page);
      await viewTransitionEnded(phone.page);
      await expectTyped(phone.page, typed, "after the list came back");
      // Back is another route: it brings the search it shows, and the field is still the same element
      await phone.page.keyboard.press("Backspace");
      await phone.page.goBack();
      await phone.page.waitForURL((url) => url.searchParams.get("q") === "Angebot");
      await phone.answered();
      await settled(phone.page);
      const back = await fieldState(phone.page);
      expect({ value: back.value, same: back.same }).toEqual({ value: "Angebot", same: true });
    } finally {
      await finish(phone);
    }
  }, 90_000);

  // Another route brings its own search also when its search is the same as before (none here): words typed but not
  // sent go, as they go when the search changes. The folder opens through the sidebar's link, as the phone menu opens it.
  test("another folder with the same empty search takes the words typed but not sent", async () => {
    const phone = await openPhone();
    try {
      await tapField(phone);
      const typed: Typed = { value: "", caret: 0 };
      await typeKeys(phone, typed, "Holz", () => 40);
      await phone.page.locator('[data-k2-part="Nav"] a[href*="folder=Sent1"]').first().dispatchEvent("click");
      await phone.page.waitForURL((url) => url.searchParams.get("folder") === "Sent1");
      await phone.answered();
      await settled(phone.page);
      await viewTransitionEnded(phone.page);
      expect(new URL(phone.page.url()).searchParams.has("q")).toBe(false);
      const state = await fieldState(phone.page);
      expect({ value: state.value, same: state.same }).toEqual({ value: "", same: true });
    } finally {
      await finish(phone);
    }
  }, 90_000);

  test.skipIf(browserName !== "chromium")(
    "an input method composing while the field's own search answers keeps its composition and the caret",
    async () => {
      const phone = await openPhone();
      try {
        await tapField(phone);
        const typed: Typed = { value: "", caret: 0 };
        await typeKeys(phone, typed, "Angebot ", () => 40);
        phone.delays.push(1_000);
        await phone.page.keyboard.press("Enter");
        // a phone keyboard composes a word (autocorrect, a Japanese or Chinese input method) while the answer arrives
        await phone.cdp!.send("Input.imeSetComposition", { text: "ho", selectionStart: 2, selectionEnd: 2 });
        await phone.page.waitForTimeout(1_200);
        await phone.cdp!.send("Input.imeSetComposition", { text: "hol", selectionStart: 3, selectionEnd: 3 });
        await phone.cdp!.send("Input.insertText", { text: "Holz" });
        typed.value += "Holz";
        typed.caret = typed.value.length;
        await landed(phone, "Angebot");
        await expectTyped(phone.page, typed, "after the composition and the answer");
      } finally {
        await finish(phone);
      }
    },
    90_000,
  );
});
