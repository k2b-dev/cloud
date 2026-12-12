import { expect, spyOn, test } from "bun:test";
import { createComponent } from "solid-js";
import { isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../../ui/test/dom";

const domTest = isServer ? test.skip : test;

domTest("leaving a note cancels the cover choice before it can touch another note", async () => {
  const dom = createDomTestHarness();
  const files = await import("@k2b/cloud/browser/files");
  const { default: Picker } = await import("./NoteLookPickers");
  const { createNoteLook, NO_LOOK } = await import("./note-look");
  const picked = Promise.withResolvers<File[]>();
  const choose = spyOn(files, "chooseFiles").mockReturnValue(picked.promise);
  const dispose = render(() => {
    const store = createNoteLook({ notebookId: "Book01", noteId: "Note01", look: NO_LOOK, images: [], locale: () => "en" });
    store.setPicker("cover");
    return createComponent(Picker, { store, picker: "cover", me: "me", opener: () => null, onClose: () => store.setPicker(null) });
  }, dom.root);
  try {
    dom.root.querySelector<HTMLButtonElement>(".nb-up")!.click();
    const signal = choose.mock.calls[0]?.[0]?.signal;
    expect(signal?.aborted).toBe(false);
    dispose();
    expect(signal?.aborted).toBe(true);
  } finally {
    picked.resolve([]);
    dispose();
    choose.mockRestore();
    dom.cleanup();
  }
});

domTest("a failed picker import releases the opener for a second attempt", async () => {
  const dom = createDomTestHarness();
  const reload = await import("@k2b/cloud/browser/reload");
  const { default: Head } = await import("./NoteLook");
  const { createNoteLook, NO_LOOK } = await import("./note-look");
  const load = spyOn(reload, "importOnDemand").mockResolvedValue(undefined);
  const dispose = render(
    () =>
      createComponent(Head, {
        store: createNoteLook({ notebookId: "Book01", noteId: "Note01", look: NO_LOOK, images: [], locale: () => "en" }),
        canEdit: true,
        me: "me",
      }),
    dom.root,
  );
  try {
    const button = dom.root.querySelector<HTMLButtonElement>(".nb-offer")!;
    button.click();
    await Promise.resolve();
    await Promise.resolve();
    button.click();
    expect(load).toHaveBeenCalledTimes(2);
  } finally {
    dispose();
    load.mockRestore();
    dom.cleanup();
  }
});
