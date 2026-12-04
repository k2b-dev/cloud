import { afterEach, expect, test } from "bun:test";
import { createComponent, createSignal, getOwner, mergeProps } from "solid-js";
import { delegateEvents, render } from "solid-js/web";
import type { ChatComposerProps } from "../src/chat/ChatComposer";
import type { ChatDictationState, ChatMention, ChatSubmitInput } from "../src/chat/types";
import { createDomTestHarness } from "./dom";

let touchOnly = false;
const globals = globalThis as unknown as Record<string, unknown>;

afterEach(() => {
  touchOnly = false;
  delete globals.matchMedia;
});

/** Happy DOM has no popover; menus open and close with the toggle events of a real one. */
const installPopoverStub = () => {
  const open = new WeakSet<HTMLElement>();
  const prototype = HTMLElement.prototype as HTMLElement & { showPopover: () => void; hidePopover: () => void };
  const matches = prototype.matches;
  const toggle = (element: HTMLElement, newState: "open" | "closed") =>
    element.dispatchEvent(Object.assign(new Event("toggle"), { newState, oldState: newState === "open" ? "closed" : "open" }));
  Object.defineProperty(prototype, "matches", {
    configurable: true,
    writable: true,
    value(this: HTMLElement, selector: string): boolean {
      return selector === ":popover-open" ? open.has(this) : matches.call(this, selector);
    },
  });
  prototype.showPopover = function (this: HTMLElement) {
    if (open.has(this)) return;
    open.add(this);
    toggle(this, "open");
  };
  prototype.hidePopover = function (this: HTMLElement) {
    if (open.delete(this)) toggle(this, "closed");
  };
};

/** A composer with a controlled draft; `extra` adds or overrides props. */
const mount = async (initial: string, extra: Partial<ChatComposerProps> = {}) => {
  const dom = createDomTestHarness();
  installPopoverStub();
  delegateEvents(["click", "input", "keydown", "keyup", "mousedown", "pointerdown", "pointerup"]);
  globals.matchMedia = (query: string) => ({
    matches: touchOnly && query.includes("coarse"),
    media: query,
    addEventListener() {},
    removeEventListener() {},
  });
  const { ChatComposer } = await import("../src/chat/ChatComposer");
  const [value, setValue] = createSignal(initial);
  const submitted: ChatSubmitInput[] = [];
  const dispose = render(
    () =>
      createComponent(
        ChatComposer,
        // mergeProps keeps getters in `extra` reactive.
        mergeProps(
          {
            get value() {
              return value();
            },
            onValueChange: setValue,
            onSubmit(input: ChatSubmitInput) {
              submitted.push(input);
            },
            variant: "conversation" as const,
          },
          extra,
        ),
      ),
    dom.root,
  );
  const textarea = dom.root.querySelector<HTMLTextAreaElement>("textarea")!;
  const press = (init: KeyboardEventInit) => {
    const event = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...init });
    textarea.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const settle = async () => {
    await Promise.resolve();
    await Promise.resolve();
  };
  return {
    dom,
    textarea,
    value,
    setValue,
    submitted,
    press,
    settle,
    button: (label: string) => dom.root.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`),
    done: () => {
      dispose();
      dom.cleanup();
    },
  };
};

test("Enter sends and Shift+Enter, IME input and an open code block break the line", async () => {
  const composer = await mount("Hello");
  expect(composer.press({ shiftKey: true })).toBe(false);
  expect(composer.press({ isComposing: true })).toBe(false);
  // WebKit ends the composition first; the Enter that confirms it still carries keyCode 229.
  composer.textarea.dispatchEvent(new Event("compositionstart", { bubbles: true }));
  composer.textarea.dispatchEvent(new Event("compositionend", { bubbles: true }));
  expect(composer.press({ keyCode: 229 })).toBe(false);
  expect(composer.submitted).toHaveLength(0);

  // Tilde fences, longer fences, and fences in a quote are code blocks too.
  for (const draft of ["~~~js\nconst x = 1;", "````\n```\nstill code", "> ```\n> quoted"]) {
    composer.setValue(draft);
    composer.textarea.value = draft;
    composer.textarea.setSelectionRange(draft.length, draft.length);
    expect(composer.press({})).toBe(false);
  }
  expect(composer.submitted).toHaveLength(0);

  composer.setValue("Look:\n```ts\nconst a = 1;");
  composer.textarea.value = composer.value();
  composer.textarea.setSelectionRange(composer.value().length, composer.value().length);
  expect(composer.press({})).toBe(false);
  expect(composer.submitted).toHaveLength(0);
  // Ctrl/⌘+Enter sends even inside a code block.
  expect(composer.press({ ctrlKey: true })).toBe(true);
  await composer.settle();
  expect(composer.submitted.map((input) => input.text)).toEqual(["Look:\n```ts\nconst a = 1;"]);

  // A closed block no longer keeps Enter.
  composer.setValue("```\nx\n```");
  composer.textarea.value = composer.value();
  composer.textarea.setSelectionRange(composer.value().length, composer.value().length);
  expect(composer.press({})).toBe(true);
  await composer.settle();
  expect(composer.submitted).toHaveLength(2);
  composer.done();
});

test("with sendKey mod-enter, Enter breaks the line and Ctrl/⌘+Enter sends", async () => {
  const composer = await mount("Hello", { sendKey: "mod-enter" });
  expect(composer.press({})).toBe(false);
  expect(composer.submitted).toHaveLength(0);
  expect(composer.press({ metaKey: true })).toBe(true);
  await composer.settle();
  expect(composer.submitted.map((input) => input.text)).toEqual(["Hello"]);
  composer.done();
});

test("Ctrl/⌘+Enter sends while suggestions are open, and Enter picks one", async () => {
  const ran: string[] = [];
  const composer = await mount("", {
    sendKey: "mod-enter",
    commands: [{ name: "help", description: "Show help", action: () => void ran.push("help") }],
  });
  const type = (text: string) => {
    composer.textarea.value = text;
    composer.textarea.setSelectionRange(text.length, text.length);
    composer.textarea.dispatchEvent(new Event("input", { bubbles: true }));
  };
  type("/he");
  expect(composer.dom.root.querySelector('[role="option"]')).not.toBeNull();
  expect(composer.press({ ctrlKey: true })).toBe(true);
  await composer.settle();
  expect(composer.submitted.map((input) => input.text)).toEqual(["/he"]);
  expect(ran).toEqual([]);

  type("/he");
  expect(composer.press({})).toBe(true);
  await composer.settle();
  expect(ran).toEqual(["help"]);
  expect(composer.submitted).toHaveLength(1);
  composer.done();
});

test("a rejected submission returns the draft in front of what was typed meanwhile", async () => {
  let reject: (error: Error) => void = () => {};
  const errors: unknown[] = [];
  const composer = await mount("Hello", {
    onSubmit: () => new Promise<void>((_, fail) => (reject = fail)),
    onError: (error) => errors.push(error),
  });
  expect(composer.press({})).toBe(true);
  await composer.settle();
  expect(composer.value()).toBe("");
  // The field stays editable while the submission runs.
  expect(composer.textarea.disabled).toBe(false);
  composer.setValue("next");
  reject(new Error("offline"));
  await composer.settle();
  await composer.settle();
  expect(composer.value()).toBe("Hello\nnext");
  expect(errors).toHaveLength(1);
  composer.done();
});

test("on a touch-only device Enter breaks the line and Send sends while the field keeps focus", async () => {
  touchOnly = true;
  const composer = await mount("Hello");
  expect(composer.textarea.getAttribute("enterkeyhint")).toBe("enter");
  expect(composer.press({})).toBe(false);
  expect(composer.submitted).toHaveLength(0);
  const send = composer.button("Send message")!;
  const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
  send.dispatchEvent(down);
  expect(down.defaultPrevented).toBe(true);
  send.click();
  await composer.settle();
  expect(composer.submitted.map((input) => input.text)).toEqual(["Hello"]);
  composer.done();
});

test("the default composer keeps sending on Enter, also on touch-only devices, and has no hint line", async () => {
  touchOnly = true;
  const composer = await mount("Hello", { variant: "default" });
  expect(composer.dom.root.querySelector(".k2b-chat-composer__hint")).toBeNull();
  expect(composer.dom.root.querySelectorAll("textarea")).toHaveLength(1);
  expect(composer.textarea.hasAttribute("enterkeyhint")).toBe(false);
  composer.setValue("```\nstill sends");
  composer.textarea.value = composer.value();
  expect(composer.press({})).toBe(true);
  await composer.settle();
  expect(composer.submitted).toHaveLength(1);
  composer.done();
});

test("a tap on the microphone dictates and holding it asks for a voice message", async () => {
  const calls: string[] = [];
  const composer = await mount("", {
    microphone: { onDictate: () => calls.push("dictate"), onVoiceMessage: () => calls.push("voice") },
  });
  const microphone = composer.dom.root.querySelector<HTMLButtonElement>(".k2b-chat-composer__microphone-button")!;
  expect(microphone.getAttribute("aria-label")).toBe("Dictate");
  // A mouse event carries the same button; happy-dom's PointerEvent type is not the DOM one.
  const pointer = (type: string) => microphone.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0 }));
  // A click from a pointer counts its presses in `detail`; one from Enter or Space has 0.
  const click = (detail: number) => microphone.dispatchEvent(new MouseEvent("click", { bubbles: true, detail }));
  const hold = async () => {
    pointer("pointerdown");
    await new Promise((resolve) => setTimeout(resolve, 600));
  };

  pointer("pointerdown");
  pointer("pointerup");
  click(1);
  expect(calls).toEqual(["dictate"]);

  await hold();
  expect(calls).toEqual(["dictate", "voice"]);
  pointer("pointerup");
  // The click that ends the hold does not dictate as well.
  click(1);
  expect(calls).toEqual(["dictate", "voice"]);

  // A hold released outside the button has no click; the next key press still dictates.
  await hold();
  pointer("pointerleave");
  click(0);
  expect(calls).toEqual(["dictate", "voice", "voice", "dictate"]);

  // The menu next to the microphone offers both.
  composer.dom.root.querySelector<HTMLButtonElement>('button[aria-label="Microphone options"]')!.click();
  await composer.settle();
  const items = Array.from(composer.dom.document.querySelectorAll('[role="menuitem"]')).map((item) => item.textContent?.trim());
  expect(items).toEqual(["Dictate", "Record voice message"]);
  composer.done();
});

test("without live dictation a tap opens the microphone menu", async () => {
  const calls: string[] = [];
  const composer = await mount("", { microphone: { onVoiceMessage: () => calls.push("voice") } });
  const microphone = composer.dom.root.querySelector<HTMLButtonElement>(".k2b-chat-composer__microphone-button")!;
  expect(microphone.getAttribute("aria-haspopup")).toBe("menu");
  expect(microphone.getAttribute("aria-expanded")).toBe("false");
  // A tap keeps the focus in the field, so a phone keeps its keyboard.
  composer.textarea.focus();
  microphone.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
  await composer.settle();
  expect(microphone.getAttribute("aria-expanded")).toBe("true");
  expect(composer.dom.document.activeElement).toBe(composer.textarea);
  const item = composer.dom.document.querySelector<HTMLButtonElement>('[role="menuitem"]')!;
  expect(item.textContent?.trim()).toBe("Record voice message");
  item.click();
  expect(calls).toEqual(["voice"]);
  expect(microphone.getAttribute("aria-expanded")).toBe("false");
  composer.done();
});

test("from the keyboard, the microphone and its menu button move the focus into the menu", async () => {
  const composer = await mount("", { microphone: { onVoiceMessage: () => {} } });
  const microphone = composer.dom.root.querySelector<HTMLButtonElement>(".k2b-chat-composer__microphone-button")!;
  const item = () => composer.dom.document.querySelector<HTMLButtonElement>('[role="menuitem"]');
  microphone.focus();
  // Enter or Space on a button clicks it with `detail` 0.
  microphone.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
  await composer.settle();
  expect(composer.dom.document.activeElement).toBe(item());
  composer.done();

  const both = await mount("", { microphone: { onDictate: () => {}, onVoiceMessage: () => {} } });
  const options = both.button("Microphone options")!;
  options.focus();
  options.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  await both.settle();
  expect(both.dom.document.activeElement?.textContent?.trim()).toBe("Dictate");
  both.done();
});

test("a hold that the composer blocks before it completes asks for no voice message", async () => {
  const calls: string[] = [];
  const [disabled, setDisabled] = createSignal(false);
  const composer = await mount("", {
    get disabled() {
      return disabled();
    },
    microphone: { onDictate: () => calls.push("dictate"), onVoiceMessage: () => calls.push("voice") },
  });
  const microphone = composer.dom.root.querySelector<HTMLButtonElement>(".k2b-chat-composer__microphone-button")!;
  microphone.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 }));
  setDisabled(true);
  await new Promise((resolve) => setTimeout(resolve, 600));
  expect(calls).toEqual([]);
  composer.done();
});

test("the hint line shows the dictation state at its fixed place and offers to restore the original", async () => {
  const [state, setState] = createSignal<ChatDictationState | null>(null);
  const [disabled, setDisabled] = createSignal(false);
  let restored = 0;
  const composer = await mount("", {
    get disabled() {
      return disabled();
    },
    hint: "Everyone in the chat sees the reference.",
    get microphone() {
      return { onDictate: () => {}, dictation: state(), onRestoreOriginal: () => restored++ };
    },
  });
  const hint = () => composer.dom.root.querySelector(".k2b-chat-composer__hint")!;
  expect(hint().textContent).toBe("Everyone in the chat sees the reference.");
  setState("listening");
  expect(hint().textContent).toBe("Dictating …");
  const microphone = composer.button("Dictate")!;
  expect(microphone.getAttribute("aria-pressed")).toBe("true");
  expect(microphone.querySelector("i")?.className).toBe("ti ti-player-stop");
  setState("refined");
  expect(hint().textContent).toBe("Text refinedRestore original");
  hint().querySelector("button")!.click();
  expect(restored).toBe(1);
  setDisabled(true);
  expect(hint().querySelector("button")!.disabled).toBe(true);
  setDisabled(false);
  setState("interrupted");
  expect(hint().textContent).toBe("Dictation interrupted");
  setState(null);
  expect(hint().textContent).toBe("Everyone in the chat sees the reference.");
  composer.done();
});

/** Chooses an entry of the conversation's "+" menu, where emoji and formatting wait so the field keeps one key. */
const choose = async (composer: Awaited<ReturnType<typeof mount>>, label: string) => {
  composer.dom.root.querySelector<HTMLButtonElement>("[data-chat-composer-add]")!.click();
  await composer.settle();
  const items = Array.from(composer.dom.document.querySelectorAll<HTMLElement>('[role="menuitem"]'));
  items.find((item) => item.textContent?.trim() === label)!.click();
  await composer.settle();
};

test("Formatting behind + shows the formatting buttons, which format the selection like their shortcuts", async () => {
  const composer = await mount("make this bold", { formatting: true });
  // The field has no Aa of its own: formatting waits behind "+".
  expect(composer.button("Formatting")).toBeNull();
  expect(composer.dom.root.querySelector(".k2b-chat-composer__format")).toBeNull();
  await choose(composer, "Formatting");
  const group = composer.dom.root.querySelector(".k2b-chat-composer__format")!;
  expect(Array.from(group.querySelectorAll("button")).map((button) => button.getAttribute("aria-label"))).toEqual([
    "Bold (Ctrl/Cmd+B)",
    "Italic (Ctrl/Cmd+I)",
    "Bullet list (Ctrl/Cmd+Shift+8)",
  ]);

  composer.textarea.setSelectionRange(10, 14);
  composer.button("Bold (Ctrl/Cmd+B)")!.click();
  expect(composer.value()).toBe("make this **bold**");

  composer.textarea.setSelectionRange(0, 4);
  composer.press({ key: "i", ctrlKey: true });
  expect(composer.value()).toBe("*make* this **bold**");

  composer.textarea.setSelectionRange(0, 0);
  composer.button("Bullet list (Ctrl/Cmd+Shift+8)")!.click();
  expect(composer.value()).toBe("- *make* this **bold**");

  // Only the row's formats have shortcuts; other Markdown is typed, and other keys keep their browser meaning.
  composer.textarea.setSelectionRange(2, 8);
  expect(composer.press({ key: "e", ctrlKey: true })).toBe(false);
  expect(composer.press({ key: "X", code: "KeyX", ctrlKey: true, shiftKey: true })).toBe(false);
  expect(composer.value()).toBe("- *make* this **bold**");

  await choose(composer, "Formatting");
  expect(composer.dom.root.querySelector(".k2b-chat-composer__format")).toBeNull();
  composer.done();
});

test("the default composer's Aa opens the same three buttons above its footer", async () => {
  const composer = await mount("plain", { variant: "default", formatting: true });
  composer.button("Formatting")!.click();
  const group = composer.dom.root.querySelector(".k2b-chat-composer__format")!;
  expect(group.nextElementSibling?.tagName).toBe("FOOTER");
  expect(Array.from(group.querySelectorAll("button")).map((button) => button.getAttribute("aria-label"))).toEqual([
    "Bold (Ctrl/Cmd+B)",
    "Italic (Ctrl/Cmd+I)",
    "Bullet list (Ctrl/Cmd+Shift+8)",
  ]);
  composer.textarea.setSelectionRange(0, 5);
  expect(composer.press({ key: "b", ctrlKey: true })).toBe(true);
  expect(composer.value()).toBe("**plain**");
  expect(composer.press({ key: "e", ctrlKey: true })).toBe(false);
  expect(composer.value()).toBe("**plain**");
  composer.done();
});

test("formatting shortcuts stay off without formatting", async () => {
  const composer = await mount("plain");
  composer.textarea.setSelectionRange(0, 5);
  expect(composer.press({ key: "b", ctrlKey: true })).toBe(false);
  expect(composer.value()).toBe("plain");
  composer.done();
});

test("Insert emoji behind + inserts at the caret", async () => {
  const composer = await mount("Good morning", {
    emoji: {
      onOpen: ({ anchor, insert }) => {
        // the picker opens at "+", where the choice was made
        expect(anchor.hasAttribute("data-chat-composer-add")).toBe(true);
        insert(" ☀️");
      },
    },
  });
  expect(composer.button("Insert emoji")).toBeNull();
  composer.textarea.setSelectionRange(12, 12);
  await choose(composer, "Insert emoji");
  expect(composer.value()).toBe("Good morning ☀️");
  composer.done();
});

test("a :shortcode: closed before the emoji data arrived turns into its emoji when the data arrives", async () => {
  const picked: string[] = [];
  const composer = await mount("", { emoji: { onOpen: () => undefined, onPick: (emoji) => void picked.push(emoji) } });
  composer.textarea.focus();
  // Typed at once, as on a slow connection: no test before this one loaded the data, and nothing waits for it here.
  for (const character of "ok :x:") {
    const caret = composer.textarea.selectionStart;
    composer.textarea.setRangeText(character, caret, caret, "end");
    composer.textarea.dispatchEvent(Object.assign(new Event("input", { bubbles: true }), { inputType: "insertText", data: character }));
  }
  const { loadEmojiIndex } = await import("../src/inputs/emoji/emoji-index");
  await loadEmojiIndex();
  await composer.settle();
  expect(composer.value()).toBe("ok ❌");
  expect(picked).toEqual(["❌"]);
  composer.done();
});

test("the attach button opens the file choice directly, and the add menu once there are other actions", async () => {
  const chosen: string[] = [];
  const composer = await mount("", {
    fileSelection: {
      choose: async () => {
        chosen.push("files");
        return [];
      },
      onSelect: () => {},
    },
  });
  expect(composer.button("Add to chat")).toBeNull();
  // Either way the button shows a plain plus; its name says what it does.
  expect(composer.button("Attach files")!.querySelector("i")?.className).toBe("ti ti-plus");
  composer.button("Attach files")!.click();
  await composer.settle();
  expect(chosen).toEqual(["files"]);
  composer.done();

  const ran: string[] = [];
  const withActions = await mount("", {
    fileSelection: { onSelect: () => {} },
    menuActions: [{ id: "poll", label: "Poll", onSelect: () => void ran.push("poll") }],
  });
  expect(withActions.button("Attach files")).toBeNull();
  expect(withActions.button("Add to chat")!.querySelector("i")?.className).toBe("ti ti-plus");
  withActions.button("Add to chat")!.click();
  await withActions.settle();
  const items = Array.from(withActions.dom.document.querySelectorAll('[role="menuitem"]')).map((item) => item.textContent?.trim());
  expect(items).toEqual(["Attach files", "Poll"]);
  withActions.done();
});

test("the conversation row leaves out the assistant prompt's footer controls", async () => {
  const composer = await mount("", {
    models: [{ id: "m", label: "Model" }],
    contextActions: [{ id: "c", label: "Context action", onSelect: () => {} }],
    footerTools: "footer tools",
  });
  expect(composer.dom.root.querySelector("footer")).toBeNull();
  expect(composer.button("Context action")).toBeNull();
  expect(composer.dom.root.textContent).not.toContain("footer tools");
  composer.done();
});

test("a rejected submission keeps the mentions typed meanwhile on their text, also when the application moves them", async () => {
  const { reconcileChatMentions } = await import("../src/chat/composer-document");
  let reject: (error: Error) => void = () => {};
  const [draft, setDraft] = createSignal("Hello");
  const [mentions, setMentions] = createSignal<readonly ChatMention[]>([]);
  // As the Assistant does: a text change moves the mentions along with it.
  const change = (value: string) => {
    setMentions(reconcileChatMentions(draft(), value, mentions()));
    setDraft(value);
  };
  const composer = await mount("", {
    get value() {
      return draft();
    },
    onValueChange: change,
    get mentions() {
      return mentions();
    },
    onMentionsChange: setMentions,
    onSubmit: () => new Promise<void>((_, fail) => (reject = fail)),
    onError: () => {},
  });
  expect(composer.press({})).toBe(true);
  await composer.settle();
  expect(draft()).toBe("");
  change("Reference");
  setMentions([{ start: 0, end: 9, attachment: { id: "r", name: "Reference" } }]);
  reject(new Error("offline"));
  await composer.settle();
  await composer.settle();
  expect(draft()).toBe("Hello\nReference");
  expect(mentions().map(({ start, end }) => [start, end])).toEqual([[6, 15]]);
  composer.done();
});

test("sending reads the host's props only inside the composer's owner, so a conditional prop creates no stray computation", async () => {
  // Solid compiles a host's `state={a ? b : c}` into a getter that creates a computation on each read; read from an
  // event handler, outside any owner, that computation is never disposed and Solid warns after every send.
  const strays: string[] = [];
  const [stopping] = createSignal(false);
  const read = <T>(name: string, value: T) => {
    if (!getOwner()) strays.push(name);
    return value;
  };
  const composer = await mount("Hello", {
    get state() {
      return read("state", stopping() ? ("stopping" as const) : ("idle" as const));
    },
    get disabled() {
      return read("disabled", false);
    },
    get submitDisabled() {
      return read("submitDisabled", false);
    },
    get dictation() {
      return read("dictation", undefined);
    },
  });
  expect(composer.press({})).toBe(true);
  await composer.settle();
  composer.setValue("Again");
  composer.dom.root.querySelector<HTMLButtonElement>("button.k2b-chat-composer__send")!.click();
  await composer.settle();
  expect(composer.submitted.map((input) => input.text)).toEqual(["Hello", "Again"]);
  expect(strays).toEqual([]);
  composer.done();
});
