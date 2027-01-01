import { afterEach, describe, expect, mock, test } from "bun:test";
import { createComponent } from "solid-js";
import { delegateEvents, isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../ui/test/dom";
import type { ViewFormReply } from "../contracts/view-forms";
import type { FormValues, ViewFormHost } from "./forms";
import type { ViewForm } from "./schema";

const waitFor = async (condition: () => boolean, label: string) => {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (condition()) return;
    await Bun.sleep(10);
  }
  throw new Error(`Timed out waiting for ${label}`);
};

const form: ViewForm = {
  kind: "Form",
  id: "note",
  title: "New note",
  fields: [
    { kind: "text", name: "title", label: "Title", required: true, maxLength: 40 },
    { kind: "multiline", name: "body", label: "Text", value: "First line" },
    { kind: "number", name: "count", label: "Copies", min: 1, max: 5, unit: "pcs", value: 2 },
    {
      kind: "choice",
      name: "tone",
      label: "Tone",
      mode: "one",
      options: [
        { value: "calm", label: "Calm" },
        { value: "bright", label: "Bright" },
      ],
      value: "calm",
    },
  ],
  submit: "Save note",
  then: { action: "notes.action.create" },
};

const review: Extract<ViewFormReply, { status: "review" }> = {
  status: "review",
  confirmation: "0d6c1f3e-2b8a-4c5d-9e7f-1a2b3c4d5e6f",
  appName: "Notes",
  appIcon: "ti ti-notes",
  label: "Create the note",
  review: {
    locale: "en",
    sentence: {
      action: "Create the note",
      running: "Creating",
      done: "Created",
      confirm: "Create note",
      decline: "Don't run",
    },
    slots: {},
    ask: "app_asks",
    view: { version: 1, blocks: [{ kind: "Detail", title: "Note", items: [{ label: "Title", value: "Milk" }] }] },
  },
};

describe("FormBlock", () => {
  if (isServer) {
    test.skip("runs with browser export conditions", () => {});
    return;
  }

  let cleanup = () => {};
  afterEach(() => cleanup());

  const mount = async (host?: ViewFormHost, block: ViewForm = form, timeZone = "UTC", locale = "en") => {
    const dom = createDomTestHarness();
    delegateEvents(["input", "click", "keydown", "focusin", "focusout"]);
    const { FormBlock } = await import("./FormBlock");
    const { FormDateField } = await import("./FormDateField");
    const { LocaleProvider } = await import("@k2b/ui");
    const dispose = render(
      () =>
        createComponent(LocaleProvider, {
          locale,
          get children() {
            return createComponent(FormBlock, { block, locale, timeZone, host, dateField: FormDateField });
          },
        }),
      dom.root,
    );
    cleanup = () => {
      dispose();
      void dom.cleanup();
    };
    const root = dom.root;
    const control = (name: string) =>
      root.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[data-field="${name}"] input, [data-field="${name}"] textarea`)!;
    return {
      root,
      control,
      type: (name: string, value: string) => {
        const input = control(name);
        input.value = value;
        input.dispatchEvent(new Event("input", { bubbles: true }));
      },
      submit: () => root.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
      button: (label: string) =>
        [...root.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.trim() === label),
      foot: () => root.querySelector(".cloud-blocks__choice-state:not([data-held])")?.textContent?.trim(),
    };
  };

  test("draws every field with its label and initial value", async () => {
    const view = await mount({ submit: async () => ({ status: "failed" }) });
    expect(view.root.querySelector(".cloud-blocks__question")?.textContent).toBe("New note");
    expect(view.control("title").value).toBe("");
    expect(view.control("body").value).toBe("First line");
    expect(view.control("count").value).toBe("2");
    expect(
      view.root.querySelector<HTMLInputElement>('[data-field="tone"] input:checked, [data-field="tone"] [aria-checked="true"]'),
    ).not.toBeNull();
    expect(view.root.textContent).toContain("pcs");
    expect(view.button("Save note")?.disabled).toBe(false);
    expect(view.button("Save note")?.querySelector("i")).toBeNull();
    expect(view.root.querySelector("[data-paired]")).toBeNull();
  });

  test("two number fields in a row pair up when their inputs stay level; only a Query's button leads on with an arrow", async () => {
    const number = (name: string, hint?: string) => ({ kind: "number" as const, name, label: name, ...(hint ? { hint } : {}) });
    const view = await mount(
      { submit: async () => ({ status: "failed" }) },
      {
        ...form,
        fields: [number("guests", "Up to 80"), number("drinks", "Per person"), number("budget"), number("rest", "Left over")],
        then: { query: "notes.query.costs" },
      },
    );
    expect([...view.root.querySelectorAll("[data-paired]")].map((field) => field.getAttribute("data-field"))).toEqual(["guests", "drinks"]);
    expect(view.root.querySelector(".k2b-number-input__step")).toBeNull();
    expect(view.button("Save note")?.querySelector(".ti-arrow-right")).not.toBeNull();
  });

  test("a number without a step stays as entered; a declared step rounds it", async () => {
    const sent: FormValues[] = [];
    const number = (name: string, value: number, step?: number) => ({
      kind: "number" as const,
      name,
      label: name,
      value,
      ...(step ? { step } : {}),
    });
    const view = await mount(
      {
        submit: async (values) => {
          sent.push(values);
          return { status: "failed" };
        },
      },
      { ...form, fields: [number("hours", 1.5), number("rate", 80), number("pieces", 2, 1)] },
    );
    const visit = (name: string, text?: string) => {
      view.control(name).dispatchEvent(new FocusEvent("focus"));
      if (text !== undefined) view.type(name, text);
      view.control(name).dispatchEvent(new FocusEvent("blur"));
    };
    expect(view.control("hours").value).toBe("1.5");
    expect(view.control("rate").value).toBe("80");
    // a phone offers a decimal key although the number has no decimals yet
    expect(view.control("rate").getAttribute("inputmode")).toBe("decimal");
    expect(view.control("pieces").getAttribute("inputmode")).toBe("numeric");

    visit("hours");
    visit("rate", "3.25");
    visit("pieces", "3.25");
    expect([view.control("hours").value, view.control("rate").value, view.control("pieces").value]).toEqual(["1.5", "3.25", "3"]);
    view.submit();
    await waitFor(() => sent.length === 1, "the submission");
    expect(sent[0]).toEqual({ hours: 1.5, rate: 3.25, pieces: 3 });
  });

  test("checks in the browser first: nothing is sent, the field says why and takes the focus", async () => {
    const submit = mock(async (): Promise<ViewFormReply> => ({ status: "failed" }));
    const view = await mount({ submit });
    view.submit();
    await waitFor(() => view.root.textContent?.includes("Fill in this field.") ?? false, "the field error");
    expect(submit).not.toHaveBeenCalled();
    expect(view.foot()).toBe("Check the marked fields.");
    await waitFor(() => document.activeElement === view.control("title"), "the focus on the first wrong field");
    // after the first try, a field says at once when it is right
    view.type("title", "Milk");
    await waitFor(() => !view.root.textContent?.includes("Fill in this field."), "the cleared error");
  });

  test("sends the values, keeps the view while it waits, and shows Cloud's field errors with every value kept", async () => {
    let answer!: (reply: ViewFormReply) => void;
    const sent: FormValues[] = [];
    const editing: boolean[] = [];
    const view = await mount({
      submit: (values) => {
        sent.push(values);
        return new Promise((resolve) => {
          answer = resolve;
        });
      },
      onEditing: (now) => editing.push(now),
    });
    view.type("title", "Milk");
    await waitFor(() => editing.at(-1) === true, "the form in use");
    view.submit();
    await waitFor(() => sent.length === 1, "the submission");
    expect(sent[0]).toEqual({ title: "Milk", body: "First line", count: 2, tone: "calm" });
    expect(view.root.querySelector("form")?.getAttribute("aria-busy")).toBe("true");
    expect(view.button("Save note")?.disabled).toBe(true);
    expect(editing.at(-1)).toBe(true);
    answer({ status: "invalid", errors: { title: "pattern" } });
    await waitFor(() => view.root.textContent?.includes("This doesn't match the expected format.") ?? false, "Cloud's error");
    expect(view.control("title").value).toBe("Milk");
    expect(view.root.querySelector("form")?.hasAttribute("aria-busy")).toBe(false);
    expect(view.button("Save note")?.disabled).toBe(false);
  });

  test("a failed answer keeps the fields open; an unclear one is never sent twice", async () => {
    const replies: ViewFormReply[] = [{ status: "failed" }, { status: "unknown" }];
    const submit = mock(async (): Promise<ViewFormReply> => replies.shift()!);
    const view = await mount({ submit });
    view.type("title", "Milk");
    view.submit();
    await waitFor(() => view.foot() === "Your entry didn't go through. Try again.", "the failed answer");
    expect(view.button("Save note")?.disabled).toBe(false);
    view.submit();
    await waitFor(() => view.foot()?.startsWith("It's unclear") ?? false, "the unclear answer");
    // Cloud may already have used the form: no way to send it again, the values stay to be read
    expect(view.button("Save note")).toBeUndefined();
    expect(view.control("title").value).toBe("Milk");
    view.submit();
    await Bun.sleep(20);
    expect(submit).toHaveBeenCalledTimes(2);
  });

  test("a refused entry shows the app's reason, and a rebuilt place sends the correction to the form issued in its stead", async () => {
    const { issuedFormHost } = await import("./issued-form-host");
    const issued = "8a1f0d2e-6b9c-4d3a-9f1e-2c4b5a6d7e8f";
    // what the place keeps with its view, for as long as it keeps the view
    const place = { id: issued };
    const next = "3c5b7a90-1d2e-4f60-8a7b-9c0d1e2f3a4b";
    const sent: unknown[] = [];
    const replies: ViewFormReply[] = [{ status: "failed", message: "This title already exists.", formId: next }, { status: "done" }];
    const original = globalThis.fetch;
    globalThis.fetch = Object.assign(
      async (_url: unknown, init?: RequestInit) => {
        sent.push(JSON.parse(String(init?.body)));
        return Response.json(replies.shift());
      },
      { preconnect: original.preconnect },
    );
    try {
      const view = await mount(issuedFormHost(place, { locale: () => "en" }));
      view.type("title", "Milk");
      view.submit();
      await waitFor(() => view.foot() === "This title already exists.", "the app's reason");
      expect(view.control("title").value).toBe("Milk");
      expect(view.button("Save note")?.disabled).toBe(false);
      cleanup();

      const again = await mount(issuedFormHost(place, { locale: () => "en" }));
      again.type("title", "Bread");
      again.submit();
      await waitFor(() => again.foot() === "Sent", "the accepted correction");
      expect(sent).toMatchObject([
        { id: issued, values: { title: "Milk" } },
        { id: next, values: { title: "Bread" } },
      ]);
    } finally {
      globalThis.fetch = original;
    }
  });

  test("two places with the same form get ids of their own", async () => {
    const dom = createDomTestHarness();
    const { FormBlock } = await import("./FormBlock");
    const { LocaleProvider } = await import("@k2b/ui");
    const dispose = render(
      () =>
        createComponent(LocaleProvider, {
          locale: "en",
          get children() {
            return [
              createComponent(FormBlock, { block: form, locale: "en", timeZone: "UTC", dateField: undefined }),
              createComponent(FormBlock, { block: form, locale: "en", timeZone: "UTC", dateField: undefined }),
            ];
          },
        }),
      dom.root,
    );
    cleanup = () => {
      dispose();
      void dom.cleanup();
    };
    const ids = [...dom.root.querySelectorAll("[id]")].map((element) => element.id);
    expect(ids.length).toBeGreaterThan(2);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test("a review shows Cloud's approval in place; declining returns to the fields, confirming sends the confirmation", async () => {
    const calls: { values: FormValues; confirmation?: string }[] = [];
    const replies: ViewFormReply[] = [review, review, { status: "done", summary: "Note created" }];
    const view = await mount({
      approval: async () => (await import("./FormApproval")).default,
      submit: async (values, confirmation) => {
        calls.push({ values, ...(confirmation ? { confirmation } : {}) });
        return replies.shift()!;
      },
    });
    view.type("title", "Milk");
    view.submit();
    await waitFor(() => Boolean(view.button("Don't run")), "the approval");
    expect(view.button("Save note")).toBeUndefined();
    expect(view.control("title").readOnly).toBe(true);
    view.button("Don't run")!.click();
    await waitFor(() => Boolean(view.button("Save note")), "the fields again");
    expect(view.control("title").value).toBe("Milk");
    expect(view.control("title").readOnly).toBe(false);
    await waitFor(() => document.activeElement === view.button("Save note"), "the focus back on the button");

    view.submit();
    await waitFor(() => Boolean(view.button("Create note")), "the approval again");
    view.button("Create note")!.click();
    await waitFor(() => calls.length === 3, "the confirmed submission");
    expect(calls[2]).toEqual({ values: calls[0]!.values, confirmation: review.confirmation });
    await waitFor(() => view.root.textContent?.includes("Created") ?? false, "the outcome");
  });

  test("a sent form says so; an expired one says how to get a new one", async () => {
    const replies: ViewFormReply[] = [{ status: "done", summary: "Note created" }];
    const done = await mount({ submit: async () => replies.shift()! });
    done.type("title", "Milk");
    done.submit();
    await waitFor(() => done.foot() === "Note created", "the summary");
    expect(done.button("Save note")).toBeUndefined();
    cleanup();

    const reload = mock(() => {});
    const expired = await mount({ submit: async () => ({ status: "expired" }), reload });
    expired.type("title", "Milk");
    expired.submit();
    await waitFor(() => expired.foot()?.startsWith("This form is no longer open") ?? false, "the expired form");
    expect(expired.control("title").value).toBe("Milk");
    expect(expired.button("Save note")).toBeUndefined();
    expired.button("Reload")!.click();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  test("an approval that expired says so and offers a new form", async () => {
    const replies: ViewFormReply[] = [review, { status: "expired" }];
    const reload = mock(() => {});
    const view = await mount({
      approval: async () => (await import("./FormApproval")).default,
      submit: async () => replies.shift()!,
      reload,
    });
    view.type("title", "Milk");
    view.submit();
    await waitFor(() => Boolean(view.button("Create note")), "the approval");
    view.button("Create note")!.click();
    await waitFor(() => view.foot()?.startsWith("This form is no longer open") ?? false, "the expired form");
    expect(view.root.textContent).not.toContain("Creating");
    expect(view.control("title").value).toBe("Milk");
    view.button("Reload")!.click();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  test("a form its place took off the page comes back to its request, its approval and its unclear outcome", async () => {
    const progress: NonNullable<ViewFormHost["progress"]> = {};
    const answers: ((reply: ViewFormReply) => void)[] = [];
    const editing: boolean[] = [];
    const host = (): ViewFormHost => ({
      progress,
      approval: async () => (await import("./FormApproval")).default,
      onEditing: (now) => editing.push(now),
      submit: () => new Promise((resolve) => answers.push(resolve)),
    });
    const first = await mount(host());
    first.type("title", "Milk");
    first.submit();
    await waitFor(() => answers.length === 1, "the submission");
    cleanup();

    const running = await mount(host());
    expect(running.control("title").value).toBe("Milk");
    expect(running.foot()).toBe("Sending…");
    expect(running.button("Save note")?.disabled).toBe(true);
    expect(editing.at(-1)).toBe(true);
    running.submit();
    expect(answers).toHaveLength(1);
    cleanup();

    // answered while the form is away: the approval waits for the person
    answers[0]!(review);
    await Bun.sleep(0);
    const asked = await mount(host());
    await waitFor(() => Boolean(asked.button("Create note")), "the approval");
    asked.button("Create note")!.click();
    await waitFor(() => answers.length === 2, "the approved submission");
    cleanup();

    // the response of the approved Action is lost while the form is away: it is never offered to be sent again
    answers[1]!({ status: "unknown" });
    await Bun.sleep(0);
    const unclear = await mount(host());
    expect(unclear.foot()).toStartWith("It's unclear whether your entry went through.");
    expect(unclear.control("title").value).toBe("Milk");
    expect(unclear.button("Save note")).toBeUndefined();
    expect(unclear.button("Create note")).toBeUndefined();
    expect(unclear.button("Reload")).toBeDefined();
    unclear.submit();
    expect(answers).toHaveLength(2);
  });

  test("an entry the app refused while the form was away comes back with the reason, open to correct", async () => {
    const progress: NonNullable<ViewFormHost["progress"]> = {};
    const answers: ((reply: ViewFormReply) => void)[] = [];
    const host = (): ViewFormHost => ({ progress, submit: () => new Promise((resolve) => answers.push(resolve)) });
    const first = await mount(host());
    first.type("title", "Milk");
    first.submit();
    await waitFor(() => answers.length === 1, "the submission");
    cleanup();
    answers[0]!({ status: "failed", message: "This title already exists." });
    await Bun.sleep(0);

    const refused = await mount(host());
    expect(refused.foot()).toBe("This title already exists.");
    expect(refused.control("title").value).toBe("Milk");
    expect(document.activeElement).toBe(document.body);
    refused.type("title", "Bread");
    refused.submit();
    await waitFor(() => answers.length === 2, "the correction");
  });

  test("a review without the place's approval card sends nothing and keeps the form open", async () => {
    const submit = mock(async (): Promise<ViewFormReply> => review);
    const view = await mount({ submit });
    view.type("title", "Milk");
    view.submit();
    await waitFor(() => view.foot() === "Your entry didn't go through. Try again.", "the open form");
    expect(submit).toHaveBeenCalledTimes(1);
    expect(view.button("Save note")?.disabled).toBe(false);
  });

  test("the form's keys stay its own: Mod+Enter sends it, Escape with input asks before the place closes", async () => {
    const submit = mock(async (): Promise<ViewFormReply> => ({ status: "failed" }));
    const view = await mount({ submit });
    // the place around the form, such as the search dialog: Mod+Enter would run a hit's main Action, Escape closes
    const place: string[] = [];
    view.root.addEventListener("keydown", (event) => place.push(`${event.metaKey || event.ctrlKey ? "Mod+" : ""}${event.key}`));
    const press = (key: string, mod = false) =>
      view.control("title").dispatchEvent(new KeyboardEvent("keydown", { key, ctrlKey: mod, bubbles: true, cancelable: true }));

    press("Escape");
    expect(place).toEqual(["Escape"]);
    view.type("title", "Milk");
    press("Enter", true);
    await waitFor(() => submit.mock.calls.length === 1, "the form sent by Mod+Enter");
    await waitFor(() => view.button("Save note")?.disabled === false, "the open form");
    expect(place).toEqual(["Escape"]);

    press("Escape");
    expect(place).toEqual(["Escape"]);
    const discard = () =>
      [...document.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.trim() === "Discard");
    await waitFor(() => Boolean(discard()), "the question before discarding");
    discard()!.click();
    await waitFor(() => place.length === 2, "the Escape passed on");
    expect(place).toEqual(["Escape", "Escape"]);
    expect(view.control("title").value).toBe("");
  });

  const rent = (...fields: ViewForm["fields"]): ViewForm => ({
    kind: "Form",
    id: "rent",
    title: "Rent a bike",
    fields,
    submit: "Rent",
    then: { action: "bikes.action.rent" },
  });
  /** Types into one of a field's inputs as a person does: the text, then leaving the field. */
  const enter = (root: HTMLElement, field: string, value: string, index = 0) => {
    const input = root.querySelectorAll<HTMLInputElement>(`[data-field="${field}"] input[type="text"]`)[index]!;
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  };
  const texts = (root: HTMLElement, field: string) =>
    [...root.querySelectorAll<HTMLInputElement>(`[data-field="${field}"] input[type="text"]`)].map((input) =>
      input.value.replaceAll("\u202f", " "),
    );
  const clocks = (root: HTMLElement) =>
    root.querySelector("[role=status].cloud-blocks__form-clocks")?.textContent?.replaceAll("\u202f", " ");

  test("a day is sent as it is, a time as its moment, and both start with their first value in the reader's zone", async () => {
    const sent: FormValues[] = [];
    const block = rent(
      { kind: "date", name: "day", label: "Day", value: "2027-05-01" },
      { kind: "datetime", name: "pickup", label: "Pick-up", value: "2027-05-01T02:30:20Z" },
      { kind: "datetime", name: "back", label: "Back" },
    );
    const view = await mount({ submit: async (values) => (sent.push(values), { status: "failed" }) }, block, "America/New_York");
    expect(texts(view.root, "day")).toEqual(["05/01/2027"]);
    expect(texts(view.root, "pickup")).toEqual(["04/30/2027", "10:30 PM"]);
    view.submit();
    await waitFor(() => sent.length === 1, "the untouched form");
    // a value nobody changed stays the exact moment the app gave
    expect(sent[0]).toEqual({ day: "2027-05-01", pickup: "2027-05-01T02:30:20Z", back: "" });
    await waitFor(() => view.button("Rent")?.disabled === false, "the open form");
    enter(view.root, "day", "05/03/2027");
    enter(view.root, "back", "05/04/2027", 0);
    enter(view.root, "back", "6:15 PM", 1);
    view.submit();
    await waitFor(() => sent.length === 2, "the changed form");
    expect(sent[1]).toEqual({ day: "2027-05-03", pickup: "2027-05-01T02:30:20Z", back: "2027-05-04T22:15:00.000Z" });
  });

  test.each([
    // zone, day, a time the clocks skip, the one sent in its place, its moment, the next day and the time's moment there
    ["Europe/Berlin", "03/28/2027", "2:30 AM", "3:30 AM", "2027-03-28T01:30:00.000Z", "03/29/2027", "2027-03-29T00:30:00.000Z"],
    ["America/New_York", "03/14/2027", "2:30 AM", "3:30 AM", "2027-03-14T07:30:00.000Z", "03/15/2027", "2027-03-15T06:30:00.000Z"],
    ["Australia/Adelaide", "10/03/2027", "2:30 AM", "3:30 AM", "2027-10-02T17:00:00.000Z", "10/04/2027", "2027-10-03T16:00:00.000Z"],
    ["America/Havana", "03/14/2027", "12:30 AM", "1:30 AM", "2027-03-14T05:30:00.000Z", "03/15/2027", "2027-03-15T04:30:00.000Z"],
  ])("in %s a time that the clocks skip is replaced only in what is sent, and the form says so", async (...row) => {
    const [zone, day, time, used, moment, next, there] = row;
    const sent: FormValues[] = [];
    const block = rent({ kind: "datetime", name: "pickup", label: "Pick-up" });
    const view = await mount({ submit: async (values) => (sent.push(values), { status: "failed" }) }, block, zone);
    enter(view.root, "pickup", day, 0);
    enter(view.root, "pickup", time, 1);
    expect(texts(view.root, "pickup")).toEqual([day, time]);
    expect(clocks(view.root)).toBe(`The clocks go forward on this day, so there is no ${time}. ${used} is used.`);
    view.submit();
    await waitFor(() => sent.length === 1, "the submission");
    expect(sent[0]).toEqual({ pickup: moment });
    await waitFor(() => view.button("Rent")?.disabled === false, "the open form");
    // on another day the time counts as it was typed
    enter(view.root, "pickup", next, 0);
    expect(texts(view.root, "pickup")).toEqual([next, time]);
    expect(clocks(view.root)).toBe("");
    view.submit();
    await waitFor(() => sent.length === 2, "the corrected day");
    expect(sent[1]).toEqual({ pickup: there });
  });

  test("the arrow keys walk through the hour that the clocks skip", async () => {
    const sent: FormValues[] = [];
    const block = rent({ kind: "datetime", name: "pickup", label: "Pick-up", value: "2027-03-14T07:15:00Z" });
    const view = await mount({ submit: async (values) => (sent.push(values), { status: "failed" }) }, block, "America/New_York");
    const time = view.root.querySelectorAll<HTMLInputElement>('[data-field="pickup"] input[type="text"]')[1]!;
    const walk = (key: string) =>
      Array.from({ length: 6 }, () => {
        time.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
        return texts(view.root, "pickup")[1];
      });
    expect(texts(view.root, "pickup")).toEqual(["03/14/2027", "3:15 AM"]);
    expect(walk("ArrowDown")).toEqual(["3:00 AM", "2:45 AM", "2:30 AM", "2:15 AM", "2:00 AM", "1:45 AM"]);
    view.submit();
    await waitFor(() => sent.length === 1, "the submission");
    expect(sent[0]).toEqual({ pickup: "2027-03-14T06:45:00.000Z" });
    await waitFor(() => view.button("Rent")?.disabled === false, "the open form");
    expect(walk("ArrowUp")).toEqual(["2:00 AM", "2:15 AM", "2:30 AM", "2:45 AM", "3:00 AM", "3:15 AM"]);
  });

  test.each([
    // zone, day, a time that comes twice, its first and its second moment
    ["Europe/Berlin", "10/31/2027", "2:30 AM", "2027-10-31T00:30:00.000Z", "2027-10-31T01:30:00.000Z"],
    ["America/New_York", "11/07/2027", "1:30 AM", "2027-11-07T05:30:00.000Z", "2027-11-07T06:30:00.000Z"],
    ["Australia/Adelaide", "04/04/2027", "2:30 AM", "2027-04-03T16:00:00.000Z", "2027-04-03T17:00:00.000Z"],
  ])("in %s a time that comes twice is its first one, unless the app gave the second", async (zone, day, time, first, second) => {
    const sent: FormValues[] = [];
    const block = rent(
      { kind: "datetime", name: "pickup", label: "Pick-up" },
      { kind: "datetime", name: "back", label: "Back", value: second },
    );
    const view = await mount({ submit: async (values) => (sent.push(values), { status: "failed" }) }, block, zone);
    enter(view.root, "pickup", day, 0);
    enter(view.root, "pickup", time, 1);
    expect(texts(view.root, "pickup")).toEqual([day, time]);
    expect(texts(view.root, "back")).toEqual([day, time]);
    const said = [...view.root.querySelectorAll(".cloud-blocks__form-clocks")].map((line) => line.textContent?.replaceAll("\u202f", " "));
    expect(said).toEqual([
      `The clocks go back on this day, so ${time} comes twice. This is the first one, before the change.`,
      `The clocks go back on this day, so ${time} comes twice. This is the second one, after the change.`,
    ]);
    // typing the same minute again does not turn the second one into the first
    enter(view.root, "back", "9:00 AM", 1);
    enter(view.root, "back", time, 1);
    view.submit();
    await waitFor(() => sent.length === 1, "the submission");
    expect(sent[0]).toEqual({ pickup: first, back: second });
  });

  test("a date field says what is wrong in the reader's words, and nothing is sent", async () => {
    const submit = mock(async (): Promise<ViewFormReply> => ({ status: "failed" }));
    const block = rent(
      { kind: "date", name: "day", label: "Day", required: true, min: "2027-05-01", max: "2027-05-31" },
      { kind: "datetime", name: "pickup", label: "Pick-up", min: "2027-05-01T07:00:30Z", max: "2027-05-31T16:00:30Z" },
    );
    const view = await mount({ submit }, block, "Europe/Berlin", "de");
    const field = (name: string) => view.root.querySelector(`[data-field="${name}"]`)?.textContent ?? "";
    view.submit();
    await waitFor(() => field("day").includes("Dieses Feld ausfüllen."), "the missing day");
    await waitFor(() => document.activeElement === view.control("day"), "the focus on the missing day");
    enter(view.root, "day", "30.04.2027");
    expect(field("day")).toContain("01.05.2027 oder später eingeben.");
    enter(view.root, "day", "01.06.2027");
    expect(field("day")).toContain("31.05.2027 oder früher eingeben.");
    enter(view.root, "day", "31.05.2027");
    expect(field("day")).not.toContain("eingeben");
    enter(view.root, "pickup", "01.05.2027", 0);
    enter(view.root, "pickup", "09:00", 1);
    // the limit has seconds, a person enters minutes
    expect(field("pickup")).toContain("01.05.2027, 09:01 oder später eingeben.");
    enter(view.root, "pickup", "09:01", 1);
    expect(field("pickup")).not.toContain("eingeben");
    enter(view.root, "pickup", "31.05.2027", 0);
    enter(view.root, "pickup", "18:01", 1);
    expect(field("pickup")).toContain("31.05.2027, 18:00 oder früher eingeben.");
    view.submit();
    await Bun.sleep(20);
    expect(submit).not.toHaveBeenCalled();
    expect(view.foot()).toBe("Bitte die markierten Felder prüfen.");
  });

  test("half a time and text that is no day are asked for, never sent as an empty field", async () => {
    const sent: FormValues[] = [];
    const editing: boolean[] = [];
    const block = rent({ kind: "date", name: "day", label: "Day" }, { kind: "datetime", name: "pickup", label: "Pick-up" });
    const host: ViewFormHost = {
      submit: async (values) => (sent.push(values), { status: "failed" }),
      onEditing: (now) => editing.push(now),
    };
    const view = await mount(host, block);
    const inputs = () => [...view.root.querySelectorAll<HTMLInputElement>('[data-field="pickup"] input[type="text"]')];
    enter(view.root, "pickup", "05/01/2027", 0);
    await waitFor(() => editing.at(-1) === true, "the form in use");
    view.submit();
    await waitFor(() => view.foot() === "Check the marked fields.", "the missing time");
    expect(document.activeElement).toBe(inputs()[1]!);
    expect(sent).toHaveLength(0);
    enter(view.root, "pickup", "9:00 AM", 1);
    enter(view.root, "day", "02/30/2027");
    view.submit();
    await waitFor(() => document.activeElement === view.control("day"), "the focus on the day that does not exist");
    expect(view.control("day").value).toBe("02/30/2027");
    expect(sent).toHaveLength(0);
    enter(view.root, "day", "");
    // the words are gone, their room stays: the press that corrects a date may be on the button beside them
    await waitFor(() => view.root.querySelector(".cloud-blocks__choice-state[data-held]") !== null, "the corrected form");
    expect(view.foot()).toBeUndefined();
    view.submit();
    await waitFor(() => sent.length === 1, "the submission");
    expect(sent[0]).toEqual({ day: "", pickup: "2027-05-01T09:00:00.000Z" });
  });

  test("a place that takes the form off the page gets its half-typed dates back", async () => {
    const draft: NonNullable<ViewFormHost["draft"]> = {};
    const block = rent({ kind: "date", name: "day", label: "Day" }, { kind: "datetime", name: "pickup", label: "Pick-up" });
    const host = (): ViewFormHost => ({ draft, submit: async () => ({ status: "failed" }) });
    const first = await mount(host(), block);
    enter(first.root, "day", "someday");
    enter(first.root, "pickup", "5:00 PM", 1);
    await Bun.sleep(0);
    cleanup();
    const again = await mount(host(), block);
    expect(texts(again.root, "day")).toEqual(["someday"]);
    expect(texts(again.root, "pickup")).toEqual(["", "5:00 PM"]);
    again.submit();
    await waitFor(() => again.foot() === "Check the marked fields.", "the fields asked for");
  });

  test("a time the clocks skip stays as typed when the form comes back, until Cloud took it", async () => {
    const draft: NonNullable<ViewFormHost["draft"]> = {};
    const sent: FormValues[] = [];
    const block = rent({ kind: "datetime", name: "pickup", label: "Pick-up" });
    const host = (): ViewFormHost => ({ draft, submit: async (values) => (sent.push(values), { status: "done" }) });
    const first = await mount(host(), block, "Europe/Berlin");
    enter(first.root, "pickup", "03/28/2027", 0);
    enter(first.root, "pickup", "2:30 AM", 1);
    await Bun.sleep(0);
    cleanup();
    const again = await mount(host(), block, "Europe/Berlin");
    expect(texts(again.root, "pickup")).toEqual(["03/28/2027", "2:30 AM"]);
    expect(clocks(again.root)).toContain("3:30 AM is used.");
    enter(again.root, "pickup", "03/29/2027", 0);
    enter(again.root, "pickup", "03/28/2027", 0);
    again.submit();
    await waitFor(() => again.foot() === "Sent", "the sent form");
    expect(sent).toEqual([{ pickup: "2027-03-28T01:30:00.000Z" }]);
    expect(draft).toEqual({ values: undefined, typed: undefined });
  });

  test("a sending form holds its date fields without taking the focus; Cloud's errors stand at the field", async () => {
    let answer!: (reply: ViewFormReply) => void;
    const block = rent(
      { kind: "date", name: "day", label: "Day", min: "2027-05-01" },
      { kind: "datetime", name: "pickup", label: "Pick-up" },
    );
    const view = await mount({ submit: () => new Promise((resolve) => (answer = resolve)) }, block);
    enter(view.root, "day", "05/03/2027");
    enter(view.root, "pickup", "05/03/2027", 0);
    enter(view.root, "pickup", "9:00 AM", 1);
    const time = view.root.querySelectorAll<HTMLInputElement>('[data-field="pickup"] input[type="text"]')[1]!;
    time.focus();
    view.submit();
    await waitFor(() => view.root.querySelector("form")?.getAttribute("aria-busy") === "true", "the running request");
    expect(document.activeElement).toBe(time);
    expect(time.readOnly).toBe(true);
    time.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true }));
    expect(texts(view.root, "pickup")).toEqual(["05/03/2027", "9:00 AM"]);
    answer({ status: "invalid", errors: { day: "too_small" } });
    await waitFor(() => view.root.textContent?.includes("Enter 05/01/2027 or later.") ?? false, "Cloud's error");
    expect(time.readOnly).toBe(false);
    expect(texts(view.root, "day")).toEqual(["05/03/2027"]);
    expect(texts(view.root, "pickup")).toEqual(["05/03/2027", "9:00 AM"]);
  });

  test("Escape and Discard also clear a date that is only half typed", async () => {
    const view = await mount({ submit: async () => ({ status: "failed" }) }, rent({ kind: "datetime", name: "pickup", label: "Pick-up" }));
    enter(view.root, "pickup", "05/03/2027", 0);
    view.control("pickup").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    const discard = () =>
      [...document.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.trim() === "Discard");
    await waitFor(() => Boolean(discard()), "the question before discarding");
    discard()!.click();
    await waitFor(() => texts(view.root, "pickup").every((text) => text === ""), "the empty field");
  });

  test("answered, superseded and host-less forms only show their fields", async () => {
    const answered = await mount({ submit: async () => ({ status: "failed" }), state: "answered" });
    expect(answered.foot()).toBe("Entry received");
    expect(answered.button("Save note")).toBeUndefined();
    expect(answered.control("title").disabled).toBe(true);
    cleanup();

    const superseded = await mount({ submit: async () => ({ status: "failed" }), state: "superseded" });
    expect(superseded.foot()).toBe("No longer open. A newer answer replaced this form.");
    cleanup();

    const shown = await mount(undefined);
    expect(shown.button("Save note")).toBeUndefined();
    expect(shown.foot()).toBeUndefined();
    expect(shown.control("title").disabled).toBe(true);
  });
});
