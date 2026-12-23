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

  const mount = async (host?: ViewFormHost, block: ViewForm = form) => {
    const dom = createDomTestHarness();
    delegateEvents(["input", "click", "keydown", "focusin", "focusout"]);
    const { FormBlock } = await import("./FormBlock");
    const { LocaleProvider } = await import("@k2b/ui");
    const dispose = render(
      () =>
        createComponent(LocaleProvider, {
          locale: "en",
          get children() {
            return createComponent(FormBlock, { block, locale: "en", timeZone: "UTC", host });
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
      foot: () => root.querySelector(".cloud-blocks__choice-state")?.textContent?.trim(),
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
              createComponent(FormBlock, { block: form, locale: "en", timeZone: "UTC" }),
              createComponent(FormBlock, { block: form, locale: "en", timeZone: "UTC" }),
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
