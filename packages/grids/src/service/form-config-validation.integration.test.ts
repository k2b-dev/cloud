import { beforeAll, describe, expect } from "bun:test";
import { sql } from "@k2b/cloud";
import { err, fail, ok } from "@k2b/stdlib";
import { meterSql } from "../../../../scripts/fixtures/sql-meter";
import { testFor, testInfra } from "../../../../scripts/fixtures/test-infra";
import { fromPublicFormConfig } from "../api/form-api-shared";
import { createAuthenticatedFormRoutes } from "../api/form-authenticated-routes";
import { createPublicFormRoutes } from "../api/form-public-routes";
import { initialFormRelationLabels } from "../api/form-relation-lookup";
import { toPublicFields } from "../api/public-dto";
import { planFormComputedFields, previewFormComputedFields } from "../form-computed-fields";
import { testShortId } from "../integration-test-utils";
import { migrate } from "../migrate";
import { customAppFormRelationScope } from "./custom-app-form-relations";
import { listByTable } from "./fields";
import { validateFormConfig } from "./form-config-validation";
import * as forms from "./forms";

const postgresTest = testFor("database");

const createFixture = async () => {
  const baseId = Bun.randomUUIDv7();
  const sourceTableId = Bun.randomUUIDv7();
  const targetTableId = Bun.randomUUIDv7();
  const nameFieldId = Bun.randomUUIDv7();
  const relationFieldId = Bun.randomUUIDv7();
  const targetNameFieldId = Bun.randomUUIDv7();
  const startFieldId = Bun.randomUUIDv7();
  const dueFieldId = Bun.randomUUIDv7();
  await sql`INSERT INTO grids.bases (id, short_id, name) VALUES (${baseId}::uuid, ${testShortId()}, 'Form validation')`;
  await sql`
    INSERT INTO grids.tables (id, short_id, base_id, name, position)
    VALUES
      (${sourceTableId}::uuid, ${testShortId()}, ${baseId}::uuid, 'Requests', 0),
      (${targetTableId}::uuid, ${testShortId()}, ${baseId}::uuid, 'Contacts', 1)
  `;
  await sql`
    INSERT INTO grids.fields (id, short_id, table_id, name, type, config, position)
    VALUES
      (${nameFieldId}::uuid, ${testShortId()}, ${sourceTableId}::uuid, 'Name', 'text', '{}'::jsonb, 0),
      (
        ${relationFieldId}::uuid,
        ${testShortId()},
        ${sourceTableId}::uuid,
        'Contact',
        'relation',
        ${{ targetTableId, cardinality: "multiple" }}::jsonb,
        1
      ),
      (${targetNameFieldId}::uuid, ${testShortId()}, ${targetTableId}::uuid, 'Contact name', 'text', '{}'::jsonb, 0),
      (${startFieldId}::uuid, ${testShortId()}, ${sourceTableId}::uuid, 'Start', 'date', '{}'::jsonb, 2),
      (${dueFieldId}::uuid, ${testShortId()}, ${sourceTableId}::uuid, 'Due', 'date', '{}'::jsonb, 3)
  `;
  return { baseId, sourceTableId, targetTableId, nameFieldId, relationFieldId, targetNameFieldId, startFieldId, dueFieldId };
};

beforeAll(async () => {
  if (testInfra.database) await migrate();
});

describe("form config validation", () => {
  postgresTest("round-trips computed summaries with only visible dependency metadata", async () => {
    const fixture = await createFixture();
    try {
      const computedId = Bun.randomUUIDv7();
      await sql`INSERT INTO grids.fields (id, short_id, table_id, name, type, config, position)
        VALUES (${computedId}::uuid, ${testShortId()}, ${fixture.sourceTableId}::uuid, 'Summary', 'formula',
          ${{ expression: "CONCAT(Name, '!')" }}::jsonb, 4)`;
      const config = { fields: [{ kind: "user_input", fieldId: fixture.nameFieldId }], computedFields: [{ fieldId: computedId }] };
      const accepted = await validateFormConfig(fixture.sourceTableId, config);
      expect(accepted.ok).toBe(true);
      const hidden = await validateFormConfig(
        fixture.sourceTableId,
        {
          fields: [{ kind: "user_input", fieldId: fixture.startFieldId }],
          computedFields: [{ fieldId: computedId }],
        },
        "de",
      );
      expect(hidden.ok).toBe(false);
      if (!hidden.ok) expect(hidden.error.message).toContain("keine sichtbare Formulareingabe");
      const fields = await listByTable(fixture.sourceTableId);
      const plan = planFormComputedFields([computedId], new Set([fixture.nameFieldId]), fields);
      if (!plan) throw new Error("Missing summary plan");
      const permitted = new Set(plan.fields.map((field) => field.id));
      const projected = await toPublicFields(fields.filter((field) => permitted.has(field.id)));
      expect(projected.length).toBe(2);
      const name = projected.find((field) => field.type === "text")!;
      const computed = projected.find((field) => field.type === "formula")!;
      expect(previewFormComputedFields([computed.id], new Set([name.id]), projected, { [name.id]: "Ada" })).toEqual({
        kind: "values",
        values: { [computed.id]: "Ada!" },
      });
      const restored = await fromPublicFormConfig(fixture.sourceTableId, {
        fields: [{ kind: "user_input", fieldId: name.id }],
        computedFields: [{ fieldId: computed.id }],
      });
      expect(restored?.computedFields).toEqual([{ fieldId: computedId }]);
      expect(
        (
          await validateFormConfig(fixture.sourceTableId, {
            ...config,
            fields: [{ kind: "form_value", fieldId: fixture.nameFieldId, value: "Hidden" }],
          })
        ).ok,
      ).toBe(false);
    } finally {
      await sql`DELETE FROM grids.bases WHERE id = ${fixture.baseId}::uuid`;
    }
  });
  postgresTest("accepts compatible visible cross-field comparisons and rejects hidden fields", async () => {
    const fixture = await createFixture();
    try {
      const rule = {
        leftFieldId: fixture.startFieldId,
        operator: "lte",
        rightFieldId: fixture.dueFieldId,
        message: "Start must be on or before Due.",
      };
      const accepted = await validateFormConfig(fixture.sourceTableId, {
        fields: [
          { kind: "user_input", fieldId: fixture.startFieldId },
          { kind: "user_input", fieldId: fixture.dueFieldId },
        ],
        validations: [rule],
      });
      expect(accepted.ok).toBe(true);

      const hidden = await validateFormConfig(fixture.sourceTableId, {
        fields: [
          { kind: "form_value", fieldId: fixture.startFieldId, value: "2026-08-13" },
          { kind: "user_input", fieldId: fixture.dueFieldId },
        ],
        validations: [rule],
      });
      expect(hidden.ok).toBe(false);
      if (!hidden.ok) expect(hidden.error.message).toContain("visible user-input fields");
    } finally {
      await sql`DELETE FROM grids.bases WHERE id = ${fixture.baseId}::uuid`;
    }
  });

  postgresTest("normalizes configured and inline-create defaults", async () => {
    const fixture = await createFixture();
    try {
      const result = await validateFormConfig(fixture.sourceTableId, {
        fields: [
          { kind: "form_value", fieldId: fixture.nameFieldId, value: "  Website  " },
          {
            kind: "user_input",
            fieldId: fixture.relationFieldId,
            inlineCreate: {
              enabled: true,
              fields: [{ fieldId: fixture.targetNameFieldId, defaultValue: "  Ada  " }],
            },
          },
        ],
      });

      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error(result.error.message);
      expect(result.data.fields).toEqual([
        { kind: "form_value", fieldId: fixture.nameFieldId, value: "Website" },
        {
          kind: "user_input",
          fieldId: fixture.relationFieldId,
          inlineCreate: {
            enabled: true,
            fields: [{ fieldId: fixture.targetNameFieldId, defaultValue: "Ada" }],
          },
        },
      ]);
    } finally {
      await sql`DELETE FROM grids.bases WHERE id = ${fixture.baseId}::uuid`;
    }
  });

  postgresTest("rejects duplicate form fields with the field name", async () => {
    const fixture = await createFixture();
    try {
      const result = await validateFormConfig(fixture.sourceTableId, {
        fields: [
          { kind: "user_input", fieldId: fixture.nameFieldId },
          { kind: "user_input", fieldId: fixture.nameFieldId },
        ],
      });

      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.message).toBe("The Form references field “Name” more than once.");
    } finally {
      await sql`DELETE FROM grids.bases WHERE id = ${fixture.baseId}::uuid`;
    }
  });
});

postgresTest("relation filter fields belong to the pinned target and schema drift invalidates selection scope", async () => {
  const fixture = await createFixture();
  try {
    const config = {
      fields: [
        {
          kind: "user_input" as const,
          fieldId: fixture.relationFieldId,
          relationFilter: { fieldId: fixture.targetNameFieldId, op: "startsWith", value: "Public" },
        },
      ],
    };
    expect((await validateFormConfig(fixture.sourceTableId, config)).ok).toBe(true);
    expect(
      (
        await validateFormConfig(fixture.sourceTableId, {
          fields: [{ ...config.fields[0], relationFilter: { fieldId: fixture.nameFieldId, op: "startsWith", value: "Public" } }],
        })
      ).ok,
    ).toBe(false);
    expect(
      (
        await validateFormConfig(fixture.sourceTableId, {
          fields: [{ ...config.fields[0], inlineCreate: { enabled: true, fields: [{ fieldId: fixture.targetNameFieldId }] } }],
        })
      ).ok,
    ).toBe(false);
    const fields = await listByTable(fixture.sourceTableId);
    const before = await customAppFormRelationScope({ tableId: fixture.sourceTableId, config }, fields, []);
    expect(before).not.toBeNull();
    await sql`UPDATE grids.fields SET config = ${{ maxLength: 20 }}::jsonb WHERE id = ${fixture.targetNameFieldId}::uuid`;
    const after = await customAppFormRelationScope({ tableId: fixture.sourceTableId, config }, fields, []);
    expect(after?.hash).not.toBe(before?.hash);
    await sql`UPDATE grids.fields SET type = 'number' WHERE id = ${fixture.targetNameFieldId}::uuid`;
    expect(await customAppFormRelationScope({ tableId: fixture.sourceTableId, config }, fields, [])).toBeNull();
  } finally {
    await sql`DELETE FROM grids.bases WHERE id = ${fixture.baseId}::uuid`;
  }
});

postgresTest("standalone filtered pickers require active tokens or Base Write and expose only matching labels", async () => {
  const fixture = await createFixture();
  try {
    const saved = await forms.create(
      {
        tableId: fixture.sourceTableId,
        name: "Filtered request",
        isPublic: true,
        config: {
          fields: [
            {
              kind: "user_input",
              fieldId: fixture.relationFieldId,
              relationFilter: { fieldId: fixture.targetNameFieldId, op: "startsWith", value: "Public" },
            },
          ],
        },
      },
      null,
    );
    if (!saved.ok) throw saved.error;
    const publicId = testShortId(),
      privateId = testShortId();
    await sql`INSERT INTO grids.records (id, short_id, table_id, data) VALUES
      (${Bun.randomUUIDv7()}::uuid, ${publicId}, ${fixture.targetTableId}::uuid, ${{ [fixture.targetNameFieldId]: "Public camera" }}::jsonb),
      (${Bun.randomUUIDv7()}::uuid, ${privateId}, ${fixture.targetTableId}::uuid, ${{ [fixture.targetNameFieldId]: "Internal camera" }}::jsonb)`;
    const relation = (await listByTable(fixture.sourceTableId)).find((field) => field.id === fixture.relationFieldId)!;
    const endpoint = `/${saved.data.shortId}/relations/${relation.shortId}/lookup`;
    const publicEndpoint = `/public/${saved.data.publicToken}/relations/${relation.shortId}/lookup`;
    const publicRoutes = createPublicFormRoutes();
    const response = await publicRoutes.request(publicEndpoint);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ items: [{ id: publicId, label: "Public camera" }] });
    expect((await publicRoutes.request(`/public/wrong/relations/${relation.shortId}/lookup`)).status).toBe(404);
    expect((await publicRoutes.request(publicEndpoint.replace(relation.shortId, "BAD001"))).status).toBe(404);
    let requiredLevel: unknown;
    const denied = createAuthenticatedFormRoutes({
      gate: async (_context, scope, level) => {
        requiredLevel = { scope, level };
        return fail(err.forbidden());
      },
    });
    expect((await denied.request(endpoint)).status).toBe(403);
    expect(requiredLevel).toEqual({ scope: { baseId: fixture.baseId }, level: "write" });
    const allowed = createAuthenticatedFormRoutes({ gate: async () => ok("write" as const) });
    const signedIn = await allowed.request(endpoint);
    expect(signedIn.status).toBe(200);
    expect(await signedIn.json()).toEqual({ items: [{ id: publicId, label: "Public camera" }] });
    await forms.update(saved.data.id, { isActive: false }, null);
    expect((await publicRoutes.request(publicEndpoint)).status).toBe(404);
    expect((await allowed.request(endpoint)).status).toBe(404);
  } finally {
    await sql`DELETE FROM grids.bases WHERE id = ${fixture.baseId}::uuid`;
  }
});

postgresTest("a form's linked defaults come with the titles the visitor's own picker would show, and no others", async () => {
  const fixture = await createFixture();
  const userId = Bun.randomUUIDv7();
  try {
    const shown = { id: Bun.randomUUIDv7(), shortId: testShortId() };
    const hidden = { id: Bun.randomUUIDv7(), shortId: testShortId() };
    await sql`INSERT INTO grids.records (id, short_id, table_id, data) VALUES
      (${shown.id}::uuid, ${shown.shortId}, ${fixture.targetTableId}::uuid, ${{ [fixture.targetNameFieldId]: "Public camera" }}::jsonb),
      (${hidden.id}::uuid, ${hidden.shortId}, ${fixture.targetTableId}::uuid, ${{ [fixture.targetNameFieldId]: "Internal camera" }}::jsonb)`;
    const entry = { kind: "user_input" as const, fieldId: fixture.relationFieldId, defaultValue: [shown.id, hidden.id] };
    const form = (filtered: boolean) => ({
      tableId: fixture.sourceTableId,
      config: {
        fields: [
          filtered
            ? { ...entry, relationFilter: { fieldId: fixture.targetNameFieldId, op: "startsWith" as const, value: "Public" } }
            : entry,
        ],
      },
    });
    const fields = await listByTable(fixture.sourceTableId);
    // a viewer keeps what it read for its request, so each reading has its own
    const labels = (filtered: boolean, reader: string | null) =>
      initialFormRelationLabels({
        form: form(filtered),
        fields,
        viewer: { userId: reader, userGroups: [], serviceAccountId: null },
        timeZone: "UTC",
        untitledLabel: "Untitled record",
      });
    // the form's own filter opens its records to everyone with the link, and only those
    expect(await labels(true, null)).toEqual({ [shown.shortId]: "Public camera" });
    // without one, a title needs read access to the linked table
    expect(await labels(false, null)).toEqual({});
    expect(await labels(false, userId)).toEqual({});
    await sql`
      INSERT INTO auth.users (id, uid, provider, profile, display_name, given_name, sn)
      VALUES (${userId}::uuid, ${`form-labels-${userId}`}, 'local', 'user', 'Form Label User', 'Form', 'User')
    `;
    const [access] = await sql<{ id: string }[]>`
      INSERT INTO auth.access (user_id, permission) VALUES (${userId}::uuid, 'read') RETURNING id::text
    `;
    await sql`INSERT INTO grids.base_access (base_id, access_id) VALUES (${fixture.baseId}::uuid, ${access!.id}::uuid)`;
    expect(await labels(false, userId)).toEqual({
      [shown.shortId]: "Public camera",
      [hidden.shortId]: "Internal camera",
    });
  } finally {
    await sql`DELETE FROM grids.bases WHERE id = ${fixture.baseId}::uuid`;
    await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
  }
});

postgresTest("a public form names every linked default, and its queries do not grow with the relations that share a table", async () => {
  const fixture = await createFixture();
  const userId = Bun.randomUUIDv7();
  const meter = await meterSql();
  try {
    await sql`
      INSERT INTO auth.users (id, uid, provider, profile, display_name, given_name, sn)
      VALUES (${userId}::uuid, ${`form-label-budget-${userId}`}, 'local', 'user', 'Form Label User', 'Form', 'User')
    `;
    const [access] = await sql<{ id: string }[]>`
      INSERT INTO auth.access (user_id, permission) VALUES (${userId}::uuid, 'read') RETURNING id::text
    `;
    await sql`INSERT INTO grids.base_access (base_id, access_id) VALUES (${fixture.baseId}::uuid, ${access!.id}::uuid)`;
    const records = Array.from({ length: 51 }, () => ({ id: Bun.randomUUIDv7(), shortId: testShortId() }));
    for (const [index, record] of records.entries())
      await sql`INSERT INTO grids.records (id, short_id, table_id, data) VALUES
        (${record.id}::uuid, ${record.shortId}, ${fixture.targetTableId}::uuid, ${{ [fixture.targetNameFieldId]: `Public ${index}` }}::jsonb)`;
    const relations = Array.from({ length: 12 }, () => Bun.randomUUIDv7());
    for (const [index, id] of relations.entries())
      await sql`INSERT INTO grids.fields (id, short_id, table_id, name, type, config, position) VALUES
        (${id}::uuid, ${testShortId()}, ${fixture.sourceTableId}::uuid, ${`Contact ${index}`}, 'relation',
          ${{ targetTableId: fixture.targetTableId, cardinality: "multiple" }}::jsonb, ${10 + index})`;
    const fields = await listByTable(fixture.sourceTableId);
    const read = async (fieldIds: string[], recordIds: string[], filter?: (index: number) => string) => {
      let labels: Record<string, string> = {};
      const statements = await meter.during(async () => {
        labels = await initialFormRelationLabels({
          form: {
            tableId: fixture.sourceTableId,
            config: {
              fields: fieldIds.map((fieldId, index) => ({
                kind: "user_input" as const,
                fieldId,
                defaultValue: recordIds,
                ...(filter
                  ? { relationFilter: { fieldId: fixture.targetNameFieldId, op: "startsWith" as const, value: filter(index) } }
                  : {}),
              })),
            },
          },
          fields,
          viewer: { userId, userGroups: [], serviceAccountId: null },
        });
      });
      return { labels, statements: statements.length };
    };
    const first = relations.slice(0, 1);
    const ids = records.map((record) => record.id);
    const all = Object.fromEntries(records.map((record, index) => [record.shortId, `Public ${index}`]));
    const same = () => "Public";
    // more defaults than one lookup answers, each with its title
    for (const filter of [undefined, same]) expect((await read(first, ids, filter)).labels).toEqual(all);
    // unfiltered relations to one table cost what one costs, for one default and for 51, and as much for either
    const one = (await read(first, ids.slice(0, 1))).statements;
    expect(one).toBeLessThanOrEqual(5);
    for (const [fieldIds, recordIds] of [
      [first, ids],
      [relations, ids.slice(0, 1)],
      [relations, ids],
    ] as const)
      expect((await read([...fieldIds], [...recordIds])).statements).toBe(one);
    // so do relations with the same filter: 51 defaults are a second lookup, however many relations have them
    const lookup = (await read(first, ids.slice(0, 1), same)).statements;
    expect(lookup).toBeLessThanOrEqual(5);
    expect((await read(relations, ids.slice(0, 1), same)).statements).toBe(lookup);
    expect((await read(first, ids, same)).statements).toBe(lookup + 1);
    const repeated = await read(relations, ids, same);
    expect(repeated.statements).toBe(lookup + 1);
    expect(repeated.labels).toEqual(all);
    // a filter of its own is a lookup of its own, and nothing else
    expect((await read(relations, ids.slice(0, 1), (index) => "Public".slice(0, 1 + (index % 6)))).statements).toBe(lookup + 5);
  } finally {
    await meter.close();
    await sql`DELETE FROM grids.bases WHERE id = ${fixture.baseId}::uuid`;
    await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
  }
});
