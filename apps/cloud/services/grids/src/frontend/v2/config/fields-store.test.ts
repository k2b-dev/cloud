import { describe, expect, setSystemTime, spyOn, test } from "bun:test";
import type { SchemaPreview } from "../../../engine/schema-change";
import type { V2TableConfig } from "../../../v2/tables";
import { v2Messages } from "../messages";
import { apiFieldsStore, dryRunOf, tableConfigOf } from "./fields-store";
import type { FieldChange } from "./schema-change";

const t = v2Messages.resolve(["de"]).t;
const anna = { id: "account:a", name: "Anna Roth", kind: "user" as const };
const stored: V2TableConfig = {
  id: "kunden",
  name: "Kunden",
  recordName: null,
  schemaVersion: 7,
  records: 342,
  finalised: null,
  baseSize: 4096,
  rules: 1,
  fields: [{ id: "rabatt", name: "Rabatt", type: "text" }],
  versions: [
    {
      version: 7,
      at: "2026-11-30T09:15:00.000Z",
      by: anna,
      steps: [{ kind: "add_field", field: { id: "rabatt", name: "Rabatt" } }],
      backup: true,
    },
    { version: 6, at: "2026-11-26T09:15:00.000Z", by: anna, steps: [{ kind: "edit_rules" }], backup: false },
    { version: 5, at: "2026-11-20T09:15:00.000Z", by: anna, steps: [{ kind: "restore", before: 4 }], backup: false },
  ],
  examples: {},
};
const retype: FieldChange[] = [
  {
    kind: "type",
    before: { id: "rabatt", name: "Rabatt", type: "text" },
    after: { id: "rabatt", name: "Rabatt", type: "decimal", scale: 2 },
  },
];
const preview = (over: Partial<SchemaPreview>): SchemaPreview => ({
  version: 7,
  steps: [],
  destructive: true,
  blocked: [],
  trashed: [],
  trashReferences: [],
  references: [],
  conversions: [],
  violations: [],
  duplicates: [],
  ...over,
});

describe("fields screen store", () => {
  test("compound duplicate preview names every field instead of blaming the first field", async () => {
    const fetch = spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({
        issues: [],
        preview: preview({ duplicates: [{ table: "kunden", rule: "pair", fields: ["rabatt", "name"], values: 1 }] }),
      }),
    );
    try {
      const store = apiFieldsStore(
        "base",
        "kunden",
        () => t,
        () => "de",
      );
      expect(await store.check(7, [...stored.fields, { id: "name", name: "Name", type: "text" }], [])).toEqual({
        ok: false,
        reason: t.valuesRepeat({ field: "Rabatt, Name" }),
      });
    } finally {
      fetch.mockRestore();
    }
  });
  for (const locale of ["de", "en"]) {
    test(`trashed references explain both preview and write refusals in ${locale}`, async () => {
      const words = v2Messages.resolve([locale]).t;
      const fetch = spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ code: "SCHEMA_TRASH_SCHEMA" }, { status: 409 }));
      try {
        const store = apiFieldsStore(
          "base",
          "kunden",
          () => words,
          () => locale,
        );
        const refused = { ok: false as const, reason: words.referenceTargetTrashed };
        expect(await store.save(7, stored.fields, [])).toEqual(refused);
        fetch.mockResolvedValue(
          Response.json({ issues: [], preview: preview({ trashReferences: [{ table: "kunden", field: "rabatt", records: 2 }] }) }),
        );
        expect(await store.check(7, stored.fields, [])).toEqual(refused);
        expect(words.referenceTargetTrashed).not.toBe(words.changedMeanwhile);
      } finally {
        fetch.mockRestore();
      }
    });
    test(`reference previews show missing targets and self-reference duplicates in ${locale}`, async () => {
      const words = v2Messages.resolve([locale]).t;
      const fetch = spyOn(globalThis, "fetch").mockResolvedValue(
        Response.json({
          issues: [],
          preview: preview({ references: [{ table: "kunden", field: "rabatt", target: "lieferanten", missing: 1 }] }),
        }),
      );
      try {
        const store = apiFieldsStore(
          "base",
          "kunden",
          () => words,
          () => locale,
        );
        expect(await store.check(7, stored.fields, [])).toEqual({ ok: false, reason: words.referenceTargetMissing });
        fetch.mockResolvedValue(
          Response.json({ issues: [], preview: preview({ duplicates: [{ table: "kunden", field: "rabatt", values: 1 }] }) }),
        );
        expect(await store.check(7, stored.fields, [])).toEqual({ ok: false, reason: words.valuesRepeat({ field: "Rabatt" }) });
      } finally {
        fetch.mockRestore();
      }
    });
    test(`a reference target conflict explains the existing values in ${locale}`, async () => {
      const words = v2Messages.resolve([locale]).t;
      const fetch = spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ code: "SCHEMA_REFERENCE" }, { status: 409 }));
      try {
        const store = apiFieldsStore(
          "base",
          "kunden",
          () => words,
          () => locale,
        );
        expect(await store.save(7, stored.fields, [])).toEqual({ ok: false, reason: words.referenceTargetMissing });
      } finally {
        fetch.mockRestore();
      }
    });
    test(`destruction barriers give distinct ${locale} restore guidance without offering a reload or blind retry`, async () => {
      const words = v2Messages.resolve([locale]).t;
      for (const [code, reason] of [
        ["RESTORE_CONTENT_DESTROYED", words.restoreContentDestroyed],
        ["RESTORE_DESTRUCTION_PENDING", words.restoreDestructionPending],
        ["RESTORE_DESTRUCTION_UNKNOWN", words.restoreDestructionUnknown],
      ] as const) {
        const fetch = spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({ code }, { status: 409 }));
        try {
          const store = apiFieldsStore(
            "base",
            "kunden",
            () => words,
            () => locale,
          );
          expect(await store.restore(7, 7)).toEqual({ ok: false, reason });
          expect(reason).not.toBe(words.changedMeanwhile);
          expect(fetch).toHaveBeenCalledTimes(1);
        } finally {
          fetch.mockRestore();
        }
      }
      expect(words.restoreContentDestroyed).toContain(locale === "de" ? "nicht mehr" : "unavailable");
      expect(words.restoreDestructionPending).toContain(locale === "de" ? "brich" : "cancel");
      expect(words.restoreDestructionUnknown).toContain(locale === "de" ? "klären" : "reconcile");
    });
    test(`another change in the way offers the same ${locale} save again and does not say that the fields changed`, async () => {
      const words = v2Messages.resolve([locale]).t;
      const fetch = spyOn(globalThis, "fetch")
        .mockResolvedValueOnce(Response.json({ code: "CONFLICT", retryable: true }, { status: 409 }))
        .mockResolvedValueOnce(Response.json({ code: "CONFLICT" }, { status: 409 }));
      try {
        const store = apiFieldsStore(
          "base",
          "kunden",
          () => words,
          () => locale,
        );
        expect(await store.save(7, stored.fields, [])).toEqual({ ok: false, reason: words.changeFailed, retry: true });
        expect(await store.save(7, stored.fields, [])).toEqual({ ok: false, reason: words.changedMeanwhile });
      } finally {
        fetch.mockRestore();
      }
    });
    test(`storage quota has its own ${locale} refusal for field changes and restore`, async () => {
      const words = v2Messages.resolve([locale]).t;
      const fetch = spyOn(globalThis, "fetch")
        .mockResolvedValueOnce(Response.json({ code: "BASE_STORAGE_QUOTA" }, { status: 409 }))
        .mockResolvedValueOnce(Response.json({ code: "BASE_STORAGE_QUOTA" }, { status: 409 }));
      try {
        const store = apiFieldsStore(
          "base",
          "kunden",
          () => words,
          () => locale,
        );
        expect(await store.save(7, stored.fields, [])).toEqual({ ok: false, reason: words.storageQuota });
        expect(await store.restore(7, 7)).toEqual({ ok: false, reason: words.storageQuota });
        expect(words.storageQuota).not.toBe(words.changedMeanwhile);
        expect(words.storageQuota).toContain(locale === "de" ? "Cloud-Administration" : "Cloud administrator");
        expect(fetch).toHaveBeenCalledTimes(2);
      } finally {
        fetch.mockRestore();
      }
    });
    test(`backup capacity has its own ${locale} refusal and sends no reload or automatic retry`, async () => {
      const words = v2Messages.resolve([locale]).t;
      const fetch = spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({ code: "BASE_BACKUP_CAPACITY" }, { status: 409 }));
      try {
        const store = apiFieldsStore(
          "base",
          "kunden",
          () => words,
          () => locale,
        );
        expect(await store.save(7, stored.fields, [])).toEqual({ ok: false, reason: words.backupCapacity });
        expect(words.backupCapacity).not.toBe(words.changedMeanwhile);
        expect(words.backupCapacity).toContain(locale === "de" ? "Cloud-Administration" : "Cloud administrator");
        expect(fetch).toHaveBeenCalledTimes(1);
      } finally {
        fetch.mockRestore();
      }
    });
    test(`a preservation hold has its own ${locale} refusal, without a retry or stale-schema message`, async () => {
      const words = v2Messages.resolve([locale]).t;
      const fetch = spyOn(globalThis, "fetch")
        .mockResolvedValueOnce(Response.json({ code: "PURGE_HELD" }, { status: 409 }))
        .mockResolvedValueOnce(Response.json({ code: "PURGE_HELD" }, { status: 409 }));
      try {
        const store = apiFieldsStore(
          "base",
          "kunden",
          () => words,
          () => locale,
        );
        expect(await store.save(7, stored.fields, [])).toEqual({ ok: false, reason: words.fieldsHeld });
        expect(words.fieldsHeld).not.toBe(words.changedMeanwhile);
        expect(await store.restore(7, 7)).toEqual({ ok: false, reason: words.backupHeld });
        expect(words.backupHeld).not.toBe(words.fieldsHeld);
      } finally {
        fetch.mockRestore();
      }
    });
  }
  test("a table from the API reads as the screens show it; the version with the backup offers it back", () => {
    setSystemTime(new Date("2026-11-30T12:00:00.000Z"));
    try {
      const config = tableConfigOf(stored, t, "de");
      expect(config).toMatchObject({ recordName: "Kunden", schemaVersion: 7, size: 4096, changed: { by: "Anna Roth" } });
      expect(config).not.toHaveProperty("finalised");
      expect(config.changed.at).toStartWith("heute ");
      expect(config.versions.map((v) => [v.words, v.at, v.backup])).toEqual([
        [["Neues Feld ", "Rabatt", ""], config.changed.at, true],
        [["Regeln geändert", "", ""], "26.11.", false],
        [["Sicherung von vor Version 4 zurückgeholt", "", ""], "20.11.", false],
      ]);
    } finally {
      setSystemTime();
    }
  });

  test("the dry run names every converted and blocked field and says whether there is a backup", () => {
    const failing = preview({
      conversions: [
        { table: "kunden", field: "rabatt", convertible: 338, empty: 3, failingCount: 1, failing: [{ id: 12, value: "zehn" }] },
      ],
    });
    const run = { convertible: 338, empty: 3, failing: 1, samples: [{ id: "12", title: "#12", now: "zehn" }] };
    expect(dryRunOf(failing, "kunden", retype)).toEqual({ backup: true, conversions: [{ field: "Rabatt", ...run }] });
    // with another change beside it the conversion still shows, each under its field's name
    const [conversion] = failing.conversions;
    const two = { ...failing, conversions: [{ ...conversion!, field: "skonto", failingCount: 0, failing: [] }, conversion!] };
    const skonto: FieldChange = {
      kind: "type",
      before: { id: "skonto", name: "Skonto", type: "text" },
      after: { id: "skonto", name: "Skonto", type: "integer" },
    };
    expect(dryRunOf(two, "kunden", [skonto, ...retype]).conversions.map(({ field, failing }) => [field, failing])).toEqual([
      ["Skonto", 0],
      ["Rabatt", 1],
    ]);
    const blocked = (field: string) => preview({ blocked: [{ table: "kunden", field, finalised: 205 }] });
    expect(dryRunOf(blocked("rabatt"), "kunden", retype).blocked).toEqual({ field: "Rabatt", finalised: 205 });
    // a new computed field writes into finalised records; the base knows it by the name it will give it
    const sum: FieldChange = { kind: "add", after: { id: "neues-feld", name: "Summe Netto", type: "sum", from: "Posten", of: "Netto" } };
    expect(dryRunOf(blocked("summe_netto"), "kunden", [sum]).blocked).toEqual({ field: "Summe Netto", finalised: 205, adds: true });
    expect(dryRunOf(preview({ destructive: false }), "kunden", [{ kind: "order" }])).toEqual({ backup: false, conversions: [] });
  });
});
