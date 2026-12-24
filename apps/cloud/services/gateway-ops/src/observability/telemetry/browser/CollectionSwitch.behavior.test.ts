import { expect, spyOn, test } from "bun:test";
import { createComponent } from "solid-js";
import { isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../../../../packages/ui/test/dom";

const browserTest = isServer ? test.skip : test;
browserTest("collection has no initial fetch, verifies writes and recovers from failed saves", async () => {
  const dom = createDomTestHarness();
  const calls: string[] = [];
  let fail = true;
  let saved = false;
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
        const request = new Request(typeof input === "string" ? new URL(input, location.origin) : input, init);
        calls.push(`${request.method} ${new URL(request.url).pathname}`);
        if (request.method === "PUT") {
          if (fail) return Response.json({ message: "failure" }, { status: 503 });
          saved = (await request.json()).updates["observability.web_vitals.enabled"];
          return Response.json({ ok: true });
        }
        return Response.json({ enabled: saved });
      },
      { preconnect: globalThis.fetch.preconnect },
    ),
  );
  const { default: CollectionSwitch } = await import("./CollectionSwitch");
  const dispose = render(() => createComponent(CollectionSwitch, { enabled: false }), dom.root);
  const tick = async () => {
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  };
  try {
    expect(calls).toEqual([]);
    dom.root.querySelector<HTMLInputElement>('input[role="switch"]')!.click();
    await tick();
    expect(dom.root.textContent).toContain("Could not verify the collection setting");
    fail = false;
    const retry = Array.from(dom.root.querySelectorAll("button")).find((button) => button.textContent?.includes("Retry"))!;
    retry.click();
    await tick();
    expect(dom.root.textContent).not.toContain("Could not verify the collection setting");
    expect(dom.root.querySelector<HTMLInputElement>('input[role="switch"]')!.checked).toBe(true);
    expect(calls.filter((call) => call.startsWith("GET"))).toHaveLength(1);
    dom.root.querySelector<HTMLInputElement>('input[role="switch"]')!.click();
    await tick();
    expect(saved).toBe(false);
  } finally {
    dispose();
    fetchSpy.mockRestore();
    dom.cleanup();
  }
});

browserTest("a pending save prevents duplicate writes and leaving the page aborts it", async () => {
  const dom = createDomTestHarness();
  let requestSignal: AbortSignal | undefined;
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      async (_input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
        requestSignal = init?.signal ?? undefined;
        return new Promise<Response>((_resolve, reject) =>
          requestSignal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true }),
        );
      },
      { preconnect: globalThis.fetch.preconnect },
    ),
  );
  const { default: CollectionSwitch } = await import("./CollectionSwitch");
  const dispose = render(() => createComponent(CollectionSwitch, { enabled: false }), dom.root);
  try {
    const control = dom.root.querySelector<HTMLInputElement>('input[role="switch"]')!;
    control.click();
    expect(control.disabled).toBe(true);
    control.click();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    dispose();
    expect(requestSignal?.aborted).toBe(true);
    await Promise.resolve();
  } finally {
    dispose();
    fetchSpy.mockRestore();
    dom.cleanup();
  }
});

browserTest("an answer that arrives after leaving the page starts no confirming read", async () => {
  const dom = createDomTestHarness();
  const calls: string[] = [];
  const answer = Promise.withResolvers<Response>();
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
        calls.push(init?.method ?? (input instanceof Request ? input.method : "GET"));
        // a transport that answers although its caller left
        return calls.length === 1 ? answer.promise : Response.json({ enabled: true });
      },
      { preconnect: globalThis.fetch.preconnect },
    ),
  );
  const { default: CollectionSwitch } = await import("./CollectionSwitch");
  const dispose = render(() => createComponent(CollectionSwitch, { enabled: false }), dom.root);
  try {
    dom.root.querySelector<HTMLInputElement>('input[role="switch"]')!.click();
    expect(calls).toEqual(["PUT"]);
    dispose();
    answer.resolve(Response.json({ ok: true }));
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls).toEqual(["PUT"]);
  } finally {
    dispose();
    fetchSpy.mockRestore();
    dom.cleanup();
  }
});
