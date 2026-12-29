import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../../../scripts/fixtures/test-infra";
import { refusalMessages } from "../service/messages";
import {
  type Caller,
  createAccount,
  createGroup,
  createPerson,
  createStorageOf,
  deletePerson,
  entryOf,
  lockPerson,
  send,
  whileChanging,
} from "./storages.test-fixture";

if (testInfra.database && testInfra.nats && testInfra.valkey) {
  const database = await useMigratedDatabase("files_refusals");
  afterAll(() => database.drop());
}
await import("../../../../../../scripts/fixtures/authorization-preload");

setDefaultTimeout(30_000);
const suite = suiteFor("database", "nats", "valkey");

/** What a call answers without a file or folder in the way. The codes of entries have tests of their own. */
type Call = {
  by: Caller;
  method: string;
  path: string;
  body?: unknown /** Whose account somebody else changes at that moment. */;
  during?: Caller;
};

const nobody = () => ({ type: "user", userId: crypto.randomUUID() });

suite("What the routes of storages refuse", () => {
  test("says it in the language of the request", async () => {
    const [owner, reader, admin, friend] = [
      await createPerson(),
      await createPerson(),
      await createPerson("Ada Admin", { admin: true }),
      await createPerson(),
    ];
    const { id, entries } = await createStorageOf(owner, [{ principal: reader.principal, permission: "read" }], "Workshop");
    const own = await entryOf(id, owner);
    const deleted = await createStorageOf(owner);
    await send(owner, "DELETE", `/storages/${deleted.id}`);
    const personal = (await send(owner, "GET", "/storages/personal")).body.id;
    const former = await createPerson();
    const abandoned = await createStorageOf(former);
    const left = (await send(former, "GET", "/storages/personal")).body.id;
    await deletePerson(former);
    const locked = await createPerson();
    await lockPerson(locked);
    const key = crypto.randomUUID();
    const wish = { name: "Workshop", icon: "folders", access: [] as unknown[], key };
    expect((await send(owner, "POST", "/storages", wish)).status).toBe(201);
    const [weak, bound] = [await createAccount(["read", "write"]), await createAccount(["read"], id)];
    const grant = (principal: unknown) => ({ principal, permission: "read" });
    const unknown = `/storages/${crypto.randomUUID()}`;

    const refused: Record<string, Call[]> = {
      STORAGE_NOT_FOUND: [
        { by: owner, method: "GET", path: unknown },
        { by: owner, method: "PATCH", path: unknown, body: { name: "Other" } },
        { by: owner, method: "DELETE", path: unknown },
        { by: owner, method: "GET", path: `${unknown}/deletion-preview` },
        { by: owner, method: "POST", path: `${unknown}/restore` },
        { by: owner, method: "GET", path: `${unknown}/access` },
        { by: owner, method: "POST", path: `${unknown}/access`, body: grant(friend.principal) },
        { by: owner, method: "PATCH", path: `${unknown}/access/${own}`, body: { permission: "read" } },
        { by: owner, method: "DELETE", path: `${unknown}/access/${own}` },
        { by: weak, method: "GET", path: "/storages/personal" },
        { by: admin, method: "GET", path: `/admin${unknown}/usage` },
        { by: admin, method: "POST", path: `/admin${unknown}/manager`, body: { principal: friend.principal } },
        { by: admin, method: "POST", path: `/admin${unknown}/handover`, body: { userId: friend.id, name: "Handed over" } },
      ],
      ONLY_MANAGERS: [
        { by: reader, method: "PATCH", path: `/storages/${id}`, body: { name: "Other" } },
        { by: reader, method: "DELETE", path: `/storages/${id}` },
        { by: reader, method: "GET", path: `/storages/${id}/deletion-preview` },
        { by: reader, method: "POST", path: `/storages/${id}/restore` },
        { by: reader, method: "GET", path: `/storages/${id}/access` },
        { by: reader, method: "POST", path: `/storages/${id}/access`, body: grant(friend.principal) },
        { by: reader, method: "PATCH", path: `/storages/${id}/access/${own}`, body: { permission: "read" } },
        { by: reader, method: "DELETE", path: `/storages/${id}/access/${own}` },
      ],
      ONLY_ADMINISTRATORS: [
        { by: owner, method: "GET", path: "/admin/storages" },
        { by: owner, method: "GET", path: `/admin/storages/${id}/usage` },
        { by: owner, method: "POST", path: `/admin/storages/${id}/manager`, body: { principal: friend.principal } },
        { by: owner, method: "POST", path: `/admin/storages/${id}/handover`, body: { userId: friend.id, name: "Handed over" } },
      ],
      CREDENTIAL_TOO_SMALL: [{ by: bound, method: "GET", path: "/storages" }],
      ONLY_MANAGERS_SHARE: [{ by: weak, method: "POST", path: "/storages", body: { name: "Shared", access: [grant(friend.principal)] } }],
      ACCESS_TWICE: [{ by: owner, method: "POST", path: "/storages", body: { name: "Shared", access: [grant(owner.principal)] } }],
      ACCESS_GONE: [{ by: owner, method: "POST", path: "/storages", body: { name: "Shared", access: [grant(nobody())] } }],
      CREATED_BEFORE: [{ by: owner, method: "POST", path: "/storages", body: { ...wish, access: [grant(friend.principal)] } }],
      PERSONAL_STORAGE: [
        { by: owner, method: "PATCH", path: `/storages/${personal}`, body: { name: "Other" } },
        { by: owner, method: "DELETE", path: `/storages/${personal}` },
        { by: owner, method: "GET", path: `/storages/${personal}/deletion-preview` },
        { by: owner, method: "POST", path: `/storages/${personal}/access`, body: grant(friend.principal) },
      ],
      STORAGE_DELETED: [
        { by: owner, method: "PATCH", path: `/storages/${deleted.id}`, body: { name: "Other" } },
        { by: owner, method: "DELETE", path: `/storages/${deleted.id}` },
        { by: owner, method: "GET", path: `/storages/${deleted.id}/deletion-preview` },
        { by: owner, method: "POST", path: `/storages/${deleted.id}/access`, body: grant(friend.principal) },
      ],
      NOT_DELETED: [{ by: owner, method: "POST", path: `/storages/${id}/restore` }],
      ACCESS_EXISTS: [{ by: owner, method: "POST", path: `/storages/${id}/access`, body: grant(reader.principal) }],
      RECIPIENT_GONE: [{ by: owner, method: "POST", path: `/storages/${id}/access`, body: grant(nobody()) }],
      ENTRY_GONE: [
        { by: owner, method: "PATCH", path: `/storages/${id}/access/${crypto.randomUUID()}`, body: { permission: "read" } },
        { by: owner, method: "DELETE", path: `/storages/${id}/access/${crypto.randomUUID()}` },
      ],
      ACCESS_BUSY: [
        {
          by: owner,
          method: "POST",
          path: "/storages",
          body: { name: "Shared", access: [grant(friend.principal)] },
          during: friend,
        },
        { by: owner, method: "POST", path: `/storages/${id}/access`, body: grant(friend.principal), during: friend },
        {
          by: owner,
          method: "PATCH",
          path: `/storages/${id}/access/${entries[0]}`,
          body: { permission: "write" },
          during: reader,
        },
        { by: owner, method: "DELETE", path: `/storages/${id}/access/${entries[0]}`, during: reader },
        {
          by: admin,
          method: "POST",
          path: `/admin/storages/${abandoned.id}/manager`,
          body: { principal: friend.principal },
          during: friend,
        },
      ],
      CANNOT_MANAGE: [
        { by: owner, method: "POST", path: `/storages/${id}/access`, body: { principal: bound.principal, permission: "admin" } },
        { by: admin, method: "POST", path: `/admin/storages/${abandoned.id}/manager`, body: { principal: locked.principal } },
        {
          by: admin,
          method: "POST",
          path: `/admin/storages/${abandoned.id}/manager`,
          body: { principal: (await createGroup([])).principal },
        },
      ],
      HAS_MANAGER: [{ by: admin, method: "POST", path: `/admin/storages/${id}/manager`, body: { principal: friend.principal } }],
      OWN_ACCESS: [{ by: admin, method: "POST", path: `/admin/storages/${abandoned.id}/manager`, body: { principal: admin.principal } }],
      NOT_ABANDONED: [
        { by: admin, method: "POST", path: `/admin/storages/${id}/handover`, body: { userId: friend.id, name: "Handed over" } },
      ],
      NAME_EMPTY: [
        { by: owner, method: "POST", path: "/storages", body: { name: " " } },
        { by: owner, method: "PATCH", path: `/storages/${id}`, body: { name: " " } },
        { by: admin, method: "POST", path: `/admin/storages/${left}/handover`, body: { userId: friend.id, name: " " } },
      ],
      STORAGE_NAME_LONG: [{ by: owner, method: "POST", path: "/storages", body: { name: "x".repeat(121) } }],
    };

    const values: Record<string, unknown> = { CREATED_BEFORE: { name: "Workshop" }, STORAGE_NAME_LONG: { limit: 120 } };
    for (const [language, other] of [
      ["de", "en"],
      ["en", "de"],
    ] as const)
      for (const [code, calls] of Object.entries(refused))
        for (const { by, method, path, body, during } of calls) {
          const asked = { ...by, headers: { ...by.headers, "accept-language": language } };
          const run = () => send(asked, method, path, body);
          const answer = await (during ? whileChanging(during, run) : run());
          const text = (locale: string) => {
            const found: unknown = Object.entries(refusalMessages.resolve([locale]).t).find(([name]) => name === code)?.[1];
            return typeof found === "function" ? found(values[code]) : found;
          };
          expect({ method, path, answer }).toMatchObject({ method, path, answer: { body: { code, message: text(language) } } });
          expect(text(language)).not.toBe(text(other));
        }

    // The last manager is protected by Cloud itself, in both languages too.
    const texts = [];
    for (const language of ["de", "en"])
      for (const [method, body] of [["DELETE"], ["PATCH", { permission: "read" }]] as const) {
        const asked = { ...owner, headers: { ...owner.headers, "accept-language": language } };
        const answer = await send(asked, method, `/storages/${id}/access/${own}`, body);
        expect(answer).toMatchObject({ status: 409, body: { code: "LAST_MANAGER" } });
        texts.push(answer.body.message);
      }
    expect(texts[0]).toBe(texts[1]);
    expect(texts[2]).toBe(texts[3]);
    expect(texts[0]).not.toBe(texts[2]);
  });
});
