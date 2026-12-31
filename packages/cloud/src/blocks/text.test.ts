import { expect, test } from "bun:test";
import { blocksText } from "./text";

test("draft recipients read as a name and address, or the part supplied", () => {
  expect(
    blocksText([
      {
        kind: "Draft",
        context: [
          {
            label: "To",
            value: [{ name: "Ruth", address: "ruth@example.test" }, { name: "Ruth" }, { address: "ruth@example.test" }, { name: "A < B" }],
          },
        ],
        fields: [],
      },
    ]),
  ).toBe("To: Ruth <ruth@example.test>, Ruth, ruth@example.test, A < B");
});

test("long recipient text finishes within the isolated formatting budget", () => {
  // Measure formatting after imports; the subprocess timeout separately bounds startup and synchronous work.
  const run = Bun.spawnSync(
    [
      process.execPath,
      "--no-env-file",
      "-e",
      `
    import { blocksText } from ${JSON.stringify(new URL("./text.ts", import.meta.url).pathname)};
    const name = "<a".repeat(100_000) + "\\nx";
    const start = performance.now();
    const result = blocksText([{ kind: "Draft", context: [{ label: "To", value: [{ name }] }], fields: [] }]);
    if (result !== "To: " + name) throw new Error("Recipient text changed");
    if (performance.now() - start > 500) throw new Error("Formatting exceeded its 500 ms budget");
    console.log("formatted");
  `,
    ],
    { stdout: "pipe", stderr: "pipe", timeout: 15_000 },
  );
  expect(run.exitCode).toBe(0);
  expect(run.stdout.toString()).toBe("formatted\n");
}, 20_000);

test("a form reads its choices by their labels, never by their stable values", () => {
  const form = (value: string | string[], mode: "one" | "many") =>
    blocksText([
      {
        kind: "Form",
        id: "plan",
        title: "Tarif",
        fields: [
          {
            kind: "choice",
            name: "plan",
            label: "Tarif",
            mode,
            options: [
              { value: "basic_2026", label: "Basis" },
              { value: "pro_2026", label: "Profi" },
            ],
            value,
          },
        ],
        submit: "Weiter",
        then: { query: "shop.query.offer" },
      },
    ]);
  expect(form("pro_2026", "one")).toBe(["Tarif", "Tarif (choice): Profi", "Weiter"].join("\n"));
  expect(form(["basic_2026", "pro_2026"], "many")).toBe(["Tarif", "Tarif (choice): Basis, Profi", "Weiter"].join("\n"));
  expect(form("pro_2026", "one")).not.toContain("pro_2026");
});

test("a form reads a day as the same day everywhere and a time with its zone", () => {
  const read = (locale: string, timeZone?: string) =>
    blocksText(
      [
        {
          kind: "Form",
          id: "rent",
          title: "Rent a bike",
          fields: [
            { kind: "date", name: "day", label: "Day", value: "2027-05-01" },
            { kind: "datetime", name: "pickup", label: "Pick-up", value: "2027-05-01T02:30:00Z" },
            { kind: "date", name: "back", label: "Back" },
          ],
          submit: "Rent",
          then: { action: "bikes.action.rent" },
        },
      ],
      { locale, timeZone },
    ).split("\n");
  const words = (locale: string, timeZone?: string) => read(locale, timeZone).map((line) => line.replaceAll("\u202f", " "));
  expect(words("en")).toEqual([
    "Rent a bike",
    "Day (date): May 1, 2027",
    "Pick-up (datetime): May 1, 2027, 2:30 AM (UTC)",
    "Back (date): —",
    "Rent",
  ]);
  expect(words("en", "America/New_York").slice(1, 3)).toEqual([
    "Day (date): May 1, 2027",
    "Pick-up (datetime): Apr 30, 2027, 10:30 PM (America/New_York, GMT-4)",
  ]);
  expect(words("de", "Asia/Kolkata").slice(1, 3)).toEqual([
    "Day (date): 01.05.2027",
    "Pick-up (datetime): 01.05.2027, 08:00 (Asia/Kolkata, GMT+5:30)",
  ]);
});
