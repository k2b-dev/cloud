import { expect, test } from "bun:test";
import { renderSafeMarkdown } from "@k2b/ui";
import { dataColors } from "@k2b/ui/v2";
import { calloutKind, calloutWord, defaultCalloutLook, sameCalloutLook } from "./callout-looks";
import { isTablerName } from "./tabler-signs";

test("a kind is every word that makes a box, in any spelling, and nothing else", () => {
  const spellings = ["Übung im Ort", "  ÜBUNG im ort ", "übung IM ORT".normalize("NFD")];
  expect(new Set(spellings.map((given) => calloutKind(calloutWord(given)!)))).toEqual(new Set(["übung im ort"]));
  expect(calloutWord("  Recipe ")).toBe("Recipe");
  for (const word of ["a", "7 days", "übung_2-b", "料理", "constructor", "a".repeat(60), "é".repeat(60).normalize("NFD")])
    expect(calloutWord(word), word).not.toBeNull();
  for (const given of ["", " ", "a".repeat(61), "recipe|50", "recipe]", "recipe] x", "recipe\n> x", "-a", "_a", "a.b", "a/b", "🍰", "<b>"])
    expect(calloutWord(given), given).toBeNull();
});

test("the default look of each word is the one that every page draws", () => {
  // What `@k2b/ui` calls a tone, by the colour it stands for.
  const tones = { zinc: "neutral", blue: "info", emerald: "success", amber: "warning", red: "danger", violet: "important" } as const;
  // The start of each icon's drawing tells them apart.
  const drawings: Record<string, string> = {
    note: "M13 20l7 -7",
    "info-circle": "M12 9h.01",
    "circle-check": "M9 12l2 2l4 -4",
    "alert-triangle": "M10.363 3.591",
    "alert-octagon": "M3 9.101v5.798",
    bulb: "M9.7 17l4.6 0",
    "message-exclamation": "M19 16v3",
    bookmark: "M18 7v14l-6 -4l-6 4v-14",
  };
  for (const word of ["note", "Info", "success", "WARNING", "danger", "tip", "important", "Caution", "recipe", "constructor"]) {
    const look = defaultCalloutLook(word);
    const html = renderSafeMarkdown(`> [!${word}]\n> Body`, { locale: "en" });
    expect(Object.entries(tones).find(([, tone]) => html.includes(`data-tone="${tone}"`))?.[0], word).toBe(look.color);
    expect(
      Object.keys(drawings).filter((icon) => html.includes(`d="${drawings[icon]}`)),
      word,
    ).toEqual([look.icon]);
    expect(html.includes("k2b-sr-only"), word).toBe(!look.showName);
    expect(isTablerName(look.icon)).toBe(true);
    expect(dataColors).toContain(look.color as never);
    expect([look.colorTo, look.angle]).toEqual([null, null]);
  }
});

test("looks are compared by what they show, not by how their word is written", () => {
  const look = defaultCalloutLook("recipe");
  expect(sameCalloutLook(look, { ...look, word: "Recipe" })).toBe(true);
  for (const change of [{ icon: "chef-hat" }, { color: "amber" }, { colorTo: "rose" }, { angle: 0 }, { showName: false }])
    expect(sameCalloutLook(look, { ...look, ...change })).toBe(false);
});
