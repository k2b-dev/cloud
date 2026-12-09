import { expect, test } from "bun:test";
import { namedLookups } from "./app-catalog-by-name";

// #4777: Spaces looked Mail up by its ID to offer invitations; now it discovers the messageDrafts role.
test("a lookup of another app by its quoted ID is found, also through an object and a plain template", () => {
  const source = [
    'const a = await getCapabilityCatalogApp("mail", undefined, authority);',
    "const b = await catalog.getCapabilityCatalogApp(`notebooks`, locale, authority);",
  ].join("\n");
  expect(namedLookups("packages/spaces/src/service/x.ts", source, "spaces")).toEqual([
    { app: "mail", line: 1 },
    { app: "notebooks", line: 2 },
  ]);
});

test("the package's own ID and an ID from a variable are no lookup by name", () => {
  const source = [
    'getCapabilityCatalogApp("spaces", undefined, authority);',
    "getCapabilityCatalogApp(appId, locale, authority);",
    "getCapabilityCatalogApp(`${prefix}mail`, locale, authority);",
    'const label = "getCapabilityCatalogApp(\\"mail\\")";',
  ].join("\n");
  expect(namedLookups("packages/spaces/src/service/x.ts", source, "spaces")).toEqual([]);
});

test("a TSX page is read as TSX", () => {
  const source = 'const read = await getCapabilityCatalogApp("mail", locale, authority);\nexport default () => <div>{read.ok}</div>;';
  expect(namedLookups("packages/core/src/pages/x.tsx", source, "core")).toEqual([{ app: "mail", line: 1 }]);
});
