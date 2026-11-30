import { describe, expect, test } from "bun:test";
import { fitWidgetSize, resolveWidgetSizes, WidgetResponseSchema } from "./widgets";

describe("WidgetResponseSchema", () => {
  test("accepts the bounded widget block contract", () => {
    expect(
      WidgetResponseSchema.safeParse({
        title: "Weather",
        href: "/app/weather?location=one",
        blocks: [{ kind: "list", items: [{ label: "Berlin", href: "/app/weather/berlin" }] }],
      }).success,
    ).toBeTrue();
  });

  for (const href of [
    "/app/weather",
    "../weather",
    "./weather",
    "#forecast",
    "?location=one",
    "https://weather.example/forecast",
    "http://weather.example/forecast",
  ]) {
    test(`preserves safe widget links: ${href}`, () => {
      expect(WidgetResponseSchema.parse({ title: "Weather", href, blocks: [] }).href).toBe(href);
    });
  }

  for (const href of [
    "/\\evil",
    "javascript:alert(1)",
    "data:text/html,unsafe",
    "vbscript:msgbox(1)",
    "file:///tmp/file",
    "/app/\nweather",
    "/app/\u0085weather",
  ]) {
    test(`rejects unsafe widget links: ${href}`, () => {
      expect(WidgetResponseSchema.safeParse({ title: "Unsafe", href, blocks: [] }).success).toBeFalse();
      expect(
        WidgetResponseSchema.safeParse({ title: "Unsafe", blocks: [{ kind: "list", items: [{ label: "item", href }] }] }).success,
      ).toBeFalse();
    });
  }

  test("strips extra fields at every widget object boundary", () => {
    expect(
      WidgetResponseSchema.parse({
        title: "Extra",
        html: "<script>",
        blocks: [{ kind: "list", extra: "ignored", items: [{ label: "Item", extra: "ignored" }] }],
      }),
    ).toEqual({ title: "Extra", blocks: [{ kind: "list", items: [{ label: "Item" }] }] });
  });

  test("retains collection and string bounds", () => {
    expect(WidgetResponseSchema.safeParse({ title: "x".repeat(501), blocks: [] }).success).toBeFalse();
    expect(
      WidgetResponseSchema.safeParse({
        title: "Many",
        blocks: Array.from({ length: 25 }, () => ({ kind: "placeholder", title: "Empty" })),
      }).success,
    ).toBeFalse();
  });
});

describe("the block kinds of a start page that shows what matters today", () => {
  const parse = (blocks: unknown[], extra: Record<string, unknown> = {}) =>
    WidgetResponseSchema.safeParse({ title: "Heute", blocks, ...extra });

  test("a day, a figure, slots, and rows with a time, a colour, people, units and a deed parse with a headline", () => {
    const result = parse(
      [
        {
          kind: "timeline",
          label: "Heute",
          from: 7,
          to: 20,
          now: 10.5,
          spans: [{ start: 8.5, end: 9.5, label: "Teamrunde", color: "#2563eb" }],
        },
        {
          kind: "list",
          items: [
            { label: "Teamrunde", time: "08:30", color: "#2563eb", state: "past", people: [{ name: "Ada Lenz" }] },
            { label: "Spätdienst", units: { filled: 3, total: 4 } },
            { label: "Lena Brandt", person: { name: "Lena Brandt" }, action: { label: "Prüfen", href: "/app/accounts/requests/1" } },
          ],
        },
        {
          kind: "figure",
          value: "8,4°",
          range: { min: -5, max: 25, low: 2.9, high: 9.1, label: "2,9° bis 9,1°", stops: [{ at: 0, color: "#0369a1" }] },
        },
        { kind: "slots", label: "letzte 24 Stunden", slots: ["ok", "warn", "bad", "none"] },
      ],
      { headline: "4 Termine heute" },
    );
    expect(result.success).toBeTrue();
  });

  test("each stays bounded: no colour but #rrggbb, no more units filled than there are, no empty or reversed scale", () => {
    expect(parse([{ kind: "list", items: [{ label: "x", color: "red" }] }]).success).toBeFalse();
    expect(parse([{ kind: "list", items: [{ label: "x", color: "#123456;background:url(x)" }] }]).success).toBeFalse();
    expect(parse([{ kind: "list", items: [{ label: "x", units: { filled: 5, total: 4 } }] }]).success).toBeFalse();
    expect(
      parse([{ kind: "list", items: [{ label: "x", people: Array.from({ length: 9 }, () => ({ name: "A" })) }] }]).success,
    ).toBeFalse();
    expect(
      parse([{ kind: "list", items: [{ label: "x", action: { label: "Prüfen", href: "javascript:alert(1)" } }] }]).success,
    ).toBeFalse();
    expect(parse([{ kind: "timeline", label: "x", from: 20, to: 7, spans: [] }]).success).toBeFalse();
    expect(parse([{ kind: "figure", value: "1", range: { min: 5, max: 5, low: 5, high: 5, label: "x" } }]).success).toBeFalse();
    expect(parse([{ kind: "slots", label: "x", slots: [] }]).success).toBeFalse();
    expect(parse([{ kind: "slots", label: "x", slots: Array.from({ length: 97 }, () => "ok") }]).success).toBeFalse();
    expect(parse([], { headline: "x".repeat(81) }).success).toBeFalse();
  });
});

describe("widget sizes", () => {
  test("a widget without sizes offers only large, and starts at its largest offered size", () => {
    expect(resolveWidgetSizes({})).toEqual({ sizes: ["large"], defaultSize: "large" });
    expect(resolveWidgetSizes({ sizes: ["medium", "small"] })).toEqual({ sizes: ["small", "medium"], defaultSize: "medium" });
    expect(resolveWidgetSizes({ sizes: ["small", "medium"], defaultSize: "small" })).toEqual({
      sizes: ["small", "medium"],
      defaultSize: "small",
    });
    expect(resolveWidgetSizes({ sizes: ["huge"], defaultSize: "small" })).toEqual({ sizes: ["large"], defaultSize: "large" });
  });

  test("a request gets the size it asks for only when the widget offers it", () => {
    const widget = { sizes: ["small", "medium"] as const, defaultSize: "small" as const };
    expect(fitWidgetSize("medium", widget)).toBe("medium");
    expect(fitWidgetSize("large", widget)).toBe("small");
    expect(fitWidgetSize(undefined, widget)).toBe("small");
  });
});
