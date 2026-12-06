import { expect, spyOn, test } from "bun:test";
import { createComponent } from "solid-js";
import { delegateEvents, isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../ui/test/dom";
import { type CodePageFixtureState, codePageFixture } from "../code-page.fixture";

const load = async () => {
  const dom = createDomTestHarness();
  try {
    const [{ default: CodeProject }, { LocaleProvider }, live, nav, client, solid] = await Promise.all([
      import("./CodeProject"),
      import("@k2b/ui"),
      import("../code-live"),
      import("@k2b/ssr/nav"),
      import("../../../capabilities/client"),
      import("@k2b/stdlib/solid"),
    ]);
    return { CodeProject, LocaleProvider, live, nav, client, solid };
  } finally {
    dom.cleanup();
  }
};
const modules = isServer ? undefined : await load();
const privateValue = "fixture-private-credential";
const waitFor = async (condition: () => boolean, label: string) => {
  for (let attempt = 0; attempt < 300; attempt++) {
    if (condition()) return;
    await Bun.sleep(10);
  }
  throw new Error(`Timed out waiting for ${label}`);
};

/**
 * Every mutation the page makes from now on, so a test can repeat their last calls as a toast's Retry would: a secret
 * value must not be kept for that, so a repeat sends nothing.
 */
const recordMutations = () => {
  const { solid } = modules!;
  const create = solid.mutation.create;
  const made: { retry: () => Promise<unknown> }[] = [];
  const spy = spyOn(solid.mutation, "create").mockImplementation((options) => {
    const made1 = create(options);
    made.push(made1);
    return made1;
  });
  return {
    repeatAll: async () => {
      for (const one of made) await one.retry();
    },
    restore: () => spy.mockRestore(),
  };
};

/** The v2 Rights tab of a fixture, in English, with the live run feed held still. */
const mount = (state: CodePageFixtureState) => {
  const { CodeProject, LocaleProvider, live } = modules!;
  const dom = createDomTestHarness();
  dom.document.documentElement.lang = "en";
  delegateEvents(["click", "input", "keydown"], dom.document);
  const follow = spyOn(live, "followCodeRuns").mockImplementation(() => () => {});
  const data = { ...codePageFixture(state, "en"), tab: "rights" as const };
  const dispose = render(
    () =>
      createComponent(LocaleProvider, {
        locale: "en",
        get children() {
          return createComponent(CodeProject, { data });
        },
      }),
    dom.root,
  );
  const dialog = () => dom.document.querySelector<HTMLElement>('[data-k2-part="Dialog"]');
  const button = (label: string, root: ParentNode = dom.document) =>
    [...root.querySelectorAll<HTMLButtonElement>("button")].find(
      (node) => node.textContent?.trim() === label || node.getAttribute("aria-label") === label,
    );
  const press = async (label: string, root?: () => ParentNode | null) => {
    await waitFor(() => !!button(label, root?.() ?? dom.document), label);
    button(label, root?.() ?? dom.document)!.click();
  };
  /** A v2 field's control, found by its label's words. */
  const field = (label: string) => {
    const name = [...dom.document.querySelectorAll("label")].find((node) => node.textContent?.trim().startsWith(label));
    const control = name?.htmlFor ? dom.document.getElementById(name.htmlFor) : null;
    if (!control) throw new Error(`Missing field ${label}`);
    return control as HTMLInputElement;
  };
  const type = (label: string, value: string) => {
    const input = field(label);
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };
  /** Opens the "…" menu of the first secret and presses one of its entries. */
  const deed = async (label: string) => {
    dom.document.querySelector<HTMLElement>("li.cp-grant button[aria-haspopup]")!.click();
    await waitFor(
      () => [...dom.document.querySelectorAll<HTMLElement>('[role="menuitem"]')].some((item) => item.textContent?.trim() === label),
      `menu entry ${label}`,
    );
    [...dom.document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) => item.textContent?.trim() === label)!.click();
  };
  return {
    dom,
    dialog,
    button,
    press,
    field,
    type,
    deed,
    async cleanup() {
      dispose();
      follow.mockRestore();
      await dom.settlePopupTimers();
      await dom.cleanup();
    },
  };
};

test.skipIf(isServer)("Add secret opens a v2 dialog that sends the value once and forgets it, even when refused", async () => {
  const { client } = modules!;
  const invoke = spyOn(client, "invokeCapabilityWithDataSchema").mockResolvedValue({
    ok: false,
    error: { code: "BAD_INPUT", message: "Fixture refusal", status: 400 },
  });
  // a fresh allowed answer for the first check and for a repeated one, so a repeat could write if a value were kept
  const allowed = () => Response.json({ version: 1, allowed: true });
  const fetchSpy = spyOn(globalThis, "fetch")
    .mockResolvedValue(allowed())
    .mockResolvedValueOnce(allowed())
    .mockResolvedValueOnce(allowed());
  const mutations = recordMutations();
  const page = mount("secrets-empty");
  try {
    await page.press("Add secret");
    await waitFor(() => !!page.dialog(), "the dialog");
    expect(page.dialog()!.textContent).toContain("Create secret");
    // Code values stand in mono; the value starts hidden and its eye shows it and hides it again.
    for (const label of ["Name", "Only send to URL", "Path starts with", "Header", "Value"])
      expect(page.field(label).closest("[data-mono]")).not.toBeNull();
    expect(page.field("Value").type).toBe("password");
    page.button("Show password", page.dialog()!)!.click();
    await waitFor(() => page.field("Value").type === "text", "the value to show");
    page.button("Show password", page.dialog()!)!.click();
    await waitFor(() => page.field("Value").type === "password", "the value to hide");
    page.type("Name", "LAGER_TOKEN");
    page.type("Only send to URL", "https://api.lager-beispiel.de/");
    page.type("Path starts with", "/v2/");
    page.type("Header", "Authorization");
    page.type("Value", privateValue);
    await page.press("Create and submit", page.dialog);
    await waitFor(() => invoke.mock.calls.length > 0, "the write");
    expect(JSON.stringify(fetchSpy.mock.calls)).not.toContain(privateValue);
    expect(invoke).toHaveBeenCalledTimes(1);
    const invocation = invoke.mock.calls[0]![0];
    expect(invocation.capabilityId).toBe("code.secret.set");
    expect(invocation.idempotencyKey).toBeUndefined();
    expect(invocation.input).toEqual({
      name: "LAGER_TOKEN",
      value: privateValue,
      binding_revision: null,
      binding: { origin: "https://api.lager-beispiel.de", pathPrefix: "/v2/", headers: ["authorization"] },
    });
    // The refusal stays in the dialog; the value has left the form and the page.
    await waitFor(() => !!page.dialog()?.querySelector('[data-k2-part="Notice"][data-tone="bad"]'), "the refusal");
    expect(page.field("Value").value).toBe("");
    expect(page.dom.document.body.innerHTML).not.toContain(privateValue);
    expect(page.dom.window.location.href).not.toContain(privateValue);
    // Nothing kept the value for a repeat: repeating every call checks and sends nothing again.
    await mutations.repeatAll();
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    // v2 controls only: no v1 dialog or text input took part.
    expect(page.dom.document.querySelector(".k2b-dialog, .k2b-text-input, .cloud-code__secret-form")).toBeNull();
  } finally {
    mutations.restore();
    invoke.mockRestore();
    fetchSpy.mockRestore();
    await page.cleanup();
  }
});

test.skipIf(isServer)("this Cloud's own address is refused before any value leaves the form, and the value stays typed", async () => {
  const { client } = modules!;
  const invoke = spyOn(client, "invokeCapabilityWithDataSchema");
  const fetchSpy = spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ version: 1, allowed: false }));
  const page = mount("secrets-empty");
  try {
    await page.press("Add secret");
    await waitFor(() => !!page.dialog(), "the dialog");
    page.type("Name", "LAGER_TOKEN");
    page.type("Only send to URL", "https://cloud.moebel-beispiel.de");
    page.type("Value", privateValue);
    await page.press("Create and submit", page.dialog);
    await waitFor(() => !!page.dom.document.body.textContent?.includes("This Cloud's own URLs are not allowed."), "the refusal");
    expect(invoke).not.toHaveBeenCalled();
    expect(JSON.stringify(fetchSpy.mock.calls)).not.toContain(privateValue);
    expect(page.button("Create and submit", page.dialog()!)!.disabled).toBe(true);
    expect(page.field("Value").value).toBe(privateValue);
    page.type("Only send to URL", "https://api.lager-beispiel.de");
    expect(page.button("Create and submit", page.dialog()!)!.disabled).toBe(false);
    await page.press("Cancel", page.dialog);
    await waitFor(() => !page.dialog(), "the dialog to close");
  } finally {
    invoke.mockRestore();
    fetchSpy.mockRestore();
    await page.cleanup();
  }
});

for (const [status, outcome] of [
  [403, "refused"],
  [503, "unknown"],
  [409, "conflict"],
] as const)
  test.skipIf(isServer)(`Replace: ${outcome} ends ${outcome === "conflict" ? "in the dialog" : "as the page's state"}`, async () => {
    const { client, nav } = modules!;
    const navigate = spyOn(nav, "documentNavigate").mockImplementation(() => {});
    const invoke = spyOn(client, "invokeCapabilityWithDataSchema").mockResolvedValue({
      ok: false,
      error: { code: "FIXTURE", message: "Fixture refusal", status },
    });
    const mutations = recordMutations();
    const page = mount("secrets");
    try {
      await page.press("Replace");
      await waitFor(() => !!page.dialog(), "the dialog");
      expect(page.dialog()!.textContent).toContain("Replace the value of BUCHHALTUNG_TOKEN");
      page.type("Value", privateValue);
      await page.press("Save", page.dialog);
      await waitFor(() => invoke.mock.calls.length > 0, "the write");
      if (outcome === "conflict") {
        await waitFor(() => !!page.dialog()?.textContent?.includes("A secret with this name exists, or it just changed."), "the conflict");
        expect(navigate).not.toHaveBeenCalled();
      } else {
        await waitFor(() => navigate.mock.calls.length > 0, "the page's state");
        expect(navigate).toHaveBeenCalledWith(`/app/mail/Mb4kd2/code?tab=secrets&secret=BUCHHALTUNG_TOKEN&notice=${outcome}`);
      }
      expect(page.dom.document.body.innerHTML).not.toContain(privateValue);
      // The field is empty and nothing else holds the value: repeating every call sends it no second time.
      await mutations.repeatAll();
      expect(invoke).toHaveBeenCalledTimes(1);
    } finally {
      mutations.restore();
      invoke.mockRestore();
      navigate.mockRestore();
      await page.cleanup();
    }
  });

test.skipIf(isServer)("Delete asks first in a v2 confirm and deletes against the shown binding", async () => {
  const { client } = modules!;
  const invoke = spyOn(client, "invokeCapabilityWithDataSchema").mockResolvedValue({
    ok: false,
    error: { code: "CONFLICT", message: "Fixture refusal", status: 409 },
  });
  const page = mount("secrets");
  try {
    await page.deed("Delete");
    await waitFor(() => !!page.dialog()?.textContent?.includes("Delete the value of BUCHHALTUNG_TOKEN?"), "the question");
    await page.press("Cancel", page.dialog);
    await waitFor(() => !page.dialog(), "the question to close");
    expect(invoke).not.toHaveBeenCalled();
    await page.deed("Delete");
    await page.press("Delete value", page.dialog);
    await waitFor(() => invoke.mock.calls.length > 0, "the delete");
    expect(invoke.mock.calls[0]![1].safeParse({ deleted: true }).success).toBe(true);
    expect(invoke.mock.calls[0]![0]).toMatchObject({
      capabilityId: "code.secret.delete",
      target: { type: "core.code" },
      input: { name: "BUCHHALTUNG_TOKEN", binding_revision: "00000000-0000-4000-8000-000300000017" },
      idempotencyKey: expect.any(String),
    });
  } finally {
    invoke.mockRestore();
    await page.cleanup();
  }
});

test.skipIf(isServer)("Change URL shows the old and the new binding, writes it with the value and submits a version", async () => {
  const { client, nav } = modules!;
  const navigate = spyOn(nav, "documentNavigate").mockImplementation(() => {});
  const invoke = spyOn(client, "invokeCapabilityWithDataSchema").mockResolvedValue({ ok: true, data: { data: {} } });
  // the destination check answers first, then the submission of the next version
  // the destination check answers first, then the submission of the next version; fresh answers again for a repeat
  const allowed = () => Response.json({ version: 1, allowed: true });
  const submitted = () => Response.json({ submission: { version: { number: 5 } } });
  const fetchSpy = spyOn(globalThis, "fetch")
    .mockResolvedValue(allowed())
    .mockResolvedValueOnce(allowed())
    .mockResolvedValueOnce(submitted())
    .mockResolvedValueOnce(allowed())
    .mockResolvedValueOnce(submitted());
  const mutations = recordMutations();
  const page = mount("secrets");
  try {
    await page.deed("Change URL …");
    await waitFor(() => !!page.dialog(), "the dialog");
    expect(page.field("Only send to URL").value).not.toBe("");
    page.type("Only send to URL", "https://api.neu-beispiel.de");
    await waitFor(() => !!page.dialog()?.querySelector(".cp-diff"), "the change");
    const rows = [...page.dialog()!.querySelectorAll(".cp-diff li")].map((row) => row.textContent?.trim());
    expect(rows).toHaveLength(2);
    expect(rows[1]).toContain("https://api.neu-beispiel.de");
    page.type("Value", privateValue);
    await page.press("Submit version 5", page.dialog);
    await waitFor(() => navigate.mock.calls.length > 0, "the submitted page");
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke.mock.calls[0]![0]).toMatchObject({
      capabilityId: "code.secret.set",
      input: {
        name: "BUCHHALTUNG_TOKEN",
        value: privateValue,
        binding_revision: "00000000-0000-4000-8000-000300000017",
        binding: { origin: "https://api.neu-beispiel.de", pathPrefix: "/", headers: ["authorization"] },
      },
    });
    // the check first, without the value; then the next version is submitted against the newest one
    const calls = fetchSpy.mock.calls.map(([url, init]) => ({ url: String(url), body: String(init?.body ?? "") }));
    expect(calls.map((call) => call.url)).toEqual(["/api/code/authoring/secretCheck", "/api/code/authoring/resubmit"]);
    expect(calls[0]!.body).not.toContain(privateValue);
    expect(JSON.parse(calls[1]!.body)).toEqual({ codeId: expect.any(String), baseVersionId: "00000000-0000-4000-8000-000100000004" });
    expect(String(navigate.mock.calls[0]![0])).toContain("secret=BUCHHALTUNG_TOKEN&notice=submitted");
    await mutations.repeatAll();
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  } finally {
    mutations.restore();
    invoke.mockRestore();
    fetchSpy.mockRestore();
    navigate.mockRestore();
    await page.cleanup();
  }
});

test.skipIf(isServer)("an unsubmitted binding offers to submit the next version from a v2 notice", async () => {
  const { nav } = modules!;
  const navigate = spyOn(nav, "documentNavigate").mockImplementation(() => {});
  const fetchSpy = spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ submission: { version: { number: 6 } } }));
  const page = mount("secrets-unsubmitted");
  try {
    const notice = () => page.dom.document.querySelector<HTMLElement>('[data-k2-part="Notice"][data-tone="warn"]');
    await waitFor(() => !!notice()?.textContent?.includes("No version uses this binding yet."), "the notice");
    const submit = [...notice()!.querySelectorAll("button")].find((node) => /Submit version \d+/.test(node.textContent ?? ""));
    submit!.click();
    await waitFor(() => navigate.mock.calls.length > 0, "the submitted page");
    expect(String(fetchSpy.mock.calls[0]![0])).toBe("/api/code/authoring/resubmit");
    expect(String(navigate.mock.calls[0]![0])).toContain("notice=submitted");
  } finally {
    navigate.mockRestore();
    fetchSpy.mockRestore();
    await page.cleanup();
  }
});
