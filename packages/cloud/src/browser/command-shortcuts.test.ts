import { expect, test } from "bun:test";
import { formatShortcut } from "@k2b/ui";
import { createDomTestHarness } from "../../../ui/test/dom";
import { collectContextAwareCommands, registerContextAwareCommand, requestContextCommandExecution } from "./command-bridge";
import { attachCommandShortcuts, contextCommandsWithShortcuts } from "./command-shortcuts";

const command = (id: string, shortcut: string) => ({ id, title: id, description: id, shortcut, action: () => {} });
const press = (target: EventTarget, key: string, options: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options });
  target.dispatchEvent(event);
  return event;
};

test("shortcut collisions fail closed and recover after owner cleanup; duplicate IDs disappear", () => {
  const dom = createDomTestHarness();
  const calls: string[] = [];
  const stopHost = attachCommandShortcuts((command) => calls.push(command.id));
  const first = registerContextAwareCommand(command("one", "ctrl+k"));
  const second = registerContextAwareCommand(command("two", "ctrl+k"));
  try {
    expect(contextCommandsWithShortcuts().every((command) => !command.shortcut)).toBe(true);
    expect(press(window, "k", { ctrlKey: true }).defaultPrevented).toBe(false);
    expect(calls).toEqual([]);
    second();
    expect(press(window, "k", { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(calls).toEqual(["one"]);
    const duplicate = registerContextAwareCommand(command("one", "ctrl+j"));
    expect(collectContextAwareCommands()).toEqual([]);
    duplicate();
    expect(contextCommandsWithShortcuts()[0]?.shortcut).toBe("ctrl+k");
  } finally {
    first();
    second();
    stopHost();
    dom.cleanup();
  }
});

test("editing, dialogs, handled keys, repeats and composition do not trigger app actions", () => {
  const dom = createDomTestHarness();
  const calls: string[] = [];
  const disposers = [
    attachCommandShortcuts((command) => calls.push(command.id)),
    registerContextAwareCommand(command("edit", "e")),
    registerContextAwareCommand(command("cloud.search", "ctrl+k")),
  ];
  try {
    const input = document.createElement("input");
    dom.root.append(input);
    press(input, "e");
    press(window, "e", { repeat: true });
    press(window, "e", { isComposing: true });
    const composing = new KeyboardEvent("keydown", { key: "e", bubbles: true, cancelable: true });
    Object.defineProperty(composing, "keyCode", { value: 229 });
    window.dispatchEvent(composing);
    expect(composing.defaultPrevented).toBe(false);
    const handled = new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, cancelable: true });
    handled.preventDefault();
    input.dispatchEvent(handled);
    expect(calls).toEqual([]);
    const dialog = document.createElement("dialog");
    dialog.open = true;
    dom.root.append(dialog);
    press(window, "e");
    press(window, "k", { ctrlKey: true });
    expect(calls).toEqual(["cloud.search"]);
    dialog.remove();
    press(window, "e");
    expect(calls).toEqual(["cloud.search", "edit"]);
  } finally {
    disposers.reverse().forEach((stop) => stop());
    dom.cleanup();
  }
});

test("registered modified shortcuts run before conflicting editor bindings", () => {
  const dom = createDomTestHarness();
  let searches = 0;
  let editorCalls = 0;
  const stop = registerContextAwareCommand(command("notebooks.search", "ctrl+shift+k"));
  const stopHost = attachCommandShortcuts(() => searches++);
  try {
    const editor = document.createElement("div");
    editor.contentEditable = "true";
    dom.root.append(editor);
    editor.addEventListener("keydown", () => editorCalls++);
    expect(press(editor, "K", { ctrlKey: true, shiftKey: true }).defaultPrevented).toBe(true);
    expect(searches).toBe(1);
    expect(editorCalls).toBe(0);
    press(editor, "b", { ctrlKey: true });
    expect(editorCalls).toBe(1);
  } finally {
    stopHost();
    stop();
    dom.cleanup();
  }
});

test("Enter runs last and leaves activation to the focused control or dialog", () => {
  const dom = createDomTestHarness();
  const calls: string[] = [];
  const stop = registerContextAwareCommand(command("review", "enter"));
  const detach = attachCommandShortcuts((item) => calls.push(item.id));
  try {
    dom.root.innerHTML = `<button><span>Review</span></button><a href="#next">Next</a><input>
      <details><summary>More</summary></details><div role="button"></div><div role="menuitemcheckbox"></div>
      <div role="listbox"><div role="option"></div></div><div role="dialog"><p>Modal</p></div>
      <div role="toolbar"><div role="group" tabindex="-1">Tag</div></div>`;
    for (const element of dom.root.querySelectorAll("button, span, a, input, summary, [role]:not([role=toolbar]), p")) {
      expect(press(element, "Enter").defaultPrevented).toBe(false);
    }
    dom.root.addEventListener("keydown", (event) => event.preventDefault(), { once: true });
    press(dom.root, "Enter");
    expect(calls).toEqual([]);
    expect(press(dom.root, "Enter").defaultPrevented).toBe(true);
    expect(calls).toEqual(["review"]);
  } finally {
    detach();
    stop();
    dom.cleanup();
  }
});

test("a widget that moves with arrow keys keeps them; elsewhere an arrow shortcut runs", () => {
  const dom = createDomTestHarness();
  const calls: string[] = [];
  const moves: string[] = [];
  const stops = [
    registerContextAwareCommand(command("page-up", "alt+arrowup")),
    attachCommandShortcuts((command) => calls.push(command.id)),
  ];
  // The test DOM reports AltGraph for every Alt key; a browser does not.
  const altUp = (target: EventTarget) => {
    const event = new KeyboardEvent("keydown", { key: "ArrowUp", altKey: true, bubbles: true, cancelable: true });
    Object.defineProperty(event, "getModifierState", { value: () => false });
    target.dispatchEvent(event);
    return event;
  };
  try {
    // A movable tree item reorders on Alt+↑ and claims the key; the page-up command waits for it.
    const item = document.createElement("div");
    item.setAttribute("role", "treeitem");
    item.addEventListener("keydown", (event) => {
      if (!event.altKey || event.key !== "ArrowUp") return;
      event.preventDefault();
      moves.push("up");
    });
    const link = document.createElement("a");
    link.href = "/elsewhere";
    dom.root.append(item, link);
    const kept = altUp(item);
    expect(moves).toEqual(["up"]);
    expect(calls).toEqual([]);
    expect(kept.defaultPrevented).toBe(true);
    // An element that does nothing with the key leaves it to the shortcut.
    expect(altUp(link).defaultPrevented).toBe(true);
    expect(altUp(window).defaultPrevented).toBe(true);
    expect(calls).toEqual(["page-up", "page-up"]);
    expect(formatShortcut("alt+arrowup").label).toBe("Alt+↑");
  } finally {
    stops.reverse().forEach((stop) => stop());
    dom.cleanup();
  }
});

test("the privacy shortcut matches the character, also with Shift on AZERTY, while typing and over a dialog", () => {
  const dom = createDomTestHarness();
  const calls: string[] = [];
  const disposers = [
    attachCommandShortcuts((command) => calls.push(command.id)),
    registerContextAwareCommand(command("cloud.privacy.now", "mod+.")),
    registerContextAwareCommand(command("other", "mod+,")),
  ];
  try {
    expect(press(window, ".", { ctrlKey: true }).defaultPrevented).toBe(true);
    // A French keyboard types "." with Shift.
    expect(press(window, ".", { ctrlKey: true, shiftKey: true, code: "Comma" }).defaultPrevented).toBe(true);
    const input = document.createElement("textarea");
    dom.root.append(input);
    press(input, ".", { ctrlKey: true });
    const dialog = document.createElement("dialog");
    dialog.open = true;
    dom.root.append(dialog);
    press(window, ".", { ctrlKey: true });
    // Other commands still wait while a dialog is open; a plain "." or Ctrl+Alt+. is no shortcut.
    press(window, ",", { ctrlKey: true });
    press(window, ".");
    press(window, ".", { ctrlKey: true, altKey: true });
    expect(calls).toEqual(["cloud.privacy.now", "cloud.privacy.now", "cloud.privacy.now", "cloud.privacy.now"]);
  } finally {
    for (const dispose of disposers) dispose();
    dom.cleanup();
  }
});

test("AltGraph text input never becomes a Ctrl+Alt command", () => {
  const dom = createDomTestHarness();
  let calls = 0;
  const stop = registerContextAwareCommand(command("new-note", "ctrl+alt+n"));
  const stopHost = attachCommandShortcuts(() => calls++);
  try {
    const event = new KeyboardEvent("keydown", { key: "ń", code: "KeyN", ctrlKey: true, altKey: true, bubbles: true, cancelable: true });
    Object.defineProperty(event, "getModifierState", { value: (key: string) => key === "AltGraph" });
    window.dispatchEvent(event);
    expect(calls).toBe(0);
    expect(event.defaultPrevented).toBe(false);
  } finally {
    stopHost();
    stop();
    dom.cleanup();
  }
});

test("Mac Option dead keys execute explicit modified letter shortcuts and display native modifiers", () => {
  const dom = createDomTestHarness();
  Object.defineProperty(navigator, "platform", { configurable: true, value: "MacIntel" });
  let calls = 0;
  const stop = registerContextAwareCommand(command("new", "mod+alt+n"));
  const stopHost = attachCommandShortcuts(() => calls++);
  try {
    press(window, "Dead", { code: "KeyN", metaKey: true, altKey: true });
    expect(calls).toBe(1);
    expect(formatShortcut("mod+alt+n").label).toBe("⌥⌘N");
    press(window, "n", { ctrlKey: true, altKey: true });
    expect(calls).toBe(1);
  } finally {
    stopHost();
    stop();
    dom.cleanup();
  }
});

test("both callback and link commands share a per-registration pending gate; unmount cancels queued execution", async () => {
  const dom = createDomTestHarness();
  try {
    for (const action of [() => {}, { command: "demo.compose", input: {} }]) {
      const stop = registerContextAwareCommand({ ...command("new", "c"), action });
      const current = collectContextAwareCommands()[0]!;
      let finish!: () => void;
      const wait = new Promise<void>((resolve) => {
        finish = resolve;
      });
      let calls = 0;
      const run = async () => {
        calls++;
        await wait;
      };
      const first = requestContextCommandExecution(current, run);
      const second = requestContextCommandExecution(current, run);
      await Promise.resolve();
      expect(calls).toBe(1);
      finish();
      await Promise.all([first, second]);
      const queued = requestContextCommandExecution(current, run);
      stop();
      await expect(queued).rejects.toThrow("no longer available");
      expect(calls).toBe(1);
    }
  } finally {
    dom.cleanup();
  }
});

test("logical letter shortcuts respect QWERTZ layout", () => {
  const dom = createDomTestHarness();
  const calls: string[] = [];
  const stops = [
    registerContextAwareCommand(command("undo", "ctrl+z")),
    registerContextAwareCommand(command("redo", "ctrl+y")),
    attachCommandShortcuts((command) => calls.push(command.id)),
  ];
  try {
    press(window, "z", { code: "KeyY", ctrlKey: true });
    expect(calls).toEqual(["undo"]);
  } finally {
    stops.forEach((stop) => stop());
    dom.cleanup();
  }
});

test("selection actions precede page actions regardless of mount order, without hiding shortcut conflicts", () => {
  const dom = createDomTestHarness();
  const page = registerContextAwareCommand(command("page-search", "ctrl+shift+k"));
  const create = registerContextAwareCommand(command("page-create", "ctrl+alt+n"));
  const selected = registerContextAwareCommand({ ...command("selected-search", "ctrl+shift+k"), scope: "selection" });
  try {
    const visible = contextCommandsWithShortcuts();
    expect(visible.map((item) => item.id)).toEqual(["selected-search", "page-search", "page-create"]);
    expect(visible[0]?.shortcut).toBeUndefined();
    expect(visible[1]?.shortcut).toBeUndefined();
    expect(visible[2]?.shortcut).toBe("ctrl+alt+n");
    selected();
    expect(contextCommandsWithShortcuts()[0]?.shortcut).toBe("ctrl+shift+k");
  } finally {
    selected();
    create();
    page();
    dom.cleanup();
  }
});
