import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { ariaShortcut, shortcutLabel } from "./shortcut-label";

const en = "en";
const de = "de";

// A person without a Mac reads "⌘⌥M" as nothing, and "Cmd/Ctrl+Alt+N" leaves the choice to the reader: `Kbd`, `menuKeys`
// and `shortcutLabel` name the keys of the person's own keyboard.
test("no text of the app names the keys of one keyboard", async () => {
  const frontend = resolve(import.meta.dir, "..");
  const found: string[] = [];
  for await (const file of new Bun.Glob("**/*.{ts,tsx}").scan(frontend)) {
    if (/\.(test|browser-harness|browser-server)\.tsx?$/.test(file)) continue;
    const code = (await Bun.file(resolve(frontend, file)).text()).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "");
    if (/[⌘⌥⇧⌃]|\b(Cmd|Ctrl|Strg)[/+]/.test(code)) found.push(file);
  }
  expect(found).toEqual([]);
});

describe("shortcut labels", () => {
  test.each(["MacIntel", "iPhone", "iPad", "iPod", "Win32", "Linux x86_64"])("uses platform key names on %s", (platform) => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: { platform } });
    try {
      const apple = /Mac|iPhone|iPad|iPod/.test(platform);
      expect(shortcutLabel("Mod-Shift-2", en)).toBe(apple ? "⇧⌘2" : "Ctrl+Shift+2");
      expect(shortcutLabel("Mod-Alt-k", en)).toBe(apple ? "⌥⌘K" : "Ctrl+Alt+K");
      expect(shortcutLabel("Mod-]", en)).toBe(apple ? "⌘]" : "Ctrl+]");
      expect(shortcutLabel("Mod-b", de)).toBe(apple ? "⌘B" : "Strg+B");
      expect(shortcutLabel("Mod-Shift-h", de)).toBe(apple ? "⇧⌘H" : "Strg+Umschalt+H");
      expect(shortcutLabel("Mod-Shift-Alt-Ctrl-k", en)).toBe(apple ? "⌃⌥⇧⌘K" : "Ctrl+Alt+Shift+K");
      expect(shortcutLabel("Mod--", en)).toBe(apple ? "⌘-" : "Ctrl+-");
      expect(ariaShortcut("Mod-Shift-2")).toBe(apple ? "Meta+Shift+2" : "Control+Shift+2");
      expect(ariaShortcut("Mod-Alt-k")).toBe(apple ? "Meta+Alt+K" : "Control+Alt+K");
    } finally {
      if (previous) Object.defineProperty(globalThis, "navigator", previous);
      else Reflect.deleteProperty(globalThis, "navigator");
    }
  });
});
