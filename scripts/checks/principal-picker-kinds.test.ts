import { expect, test } from "bun:test";
import { checkSource } from "./principal-picker-kinds";

for (const tag of ["PermissionEditor", "PrincipalPicker"]) {
  test(`${tag} accepts the inclusive default and an explicit inclusion`, () => {
    for (const prop of ["", "allowServiceAccounts", "allowServiceAccounts={true}"]) {
      expect(checkSource("apps/cloud/services/example/src/Access.tsx", `<${tag} ${prop} />`)).toEqual([]);
    }
  });
  test(`${tag} requires a reason for explicit and conditional exclusions`, () => {
    for (const prop of ["allowServiceAccounts={false}", "allowServiceAccounts={scope === 'base'}"]) {
      expect(checkSource("apps/cloud/services/example/src/Access.tsx", `<${tag} ${prop} />`)).toHaveLength(1);
    }
  });
}

test("documented user-backed workflows and test fixtures can exclude machine principals", () => {
  const source = "<PermissionEditor allowServiceAccounts={false} />";
  expect(checkSource("apps/cloud/services/assistant/src/chat-code/SecretsDialog.tsx", source)).toHaveLength(1);
  expect(checkSource("apps/cloud/services/example/src/Access.behavior.test.tsx", source)).toEqual([]);
});

test("renaming an imported picker does not bypass the guard", () => {
  expect(
    checkSource(
      "apps/cloud/services/example/src/Access.tsx",
      'import { PrincipalPicker as RecipientPicker } from "@k2b/cloud/access/ui"; <RecipientPicker allowServiceAccounts={false} />',
    ),
  ).toHaveLength(1);
});

test("Grids cannot reintroduce a machine-recipient exclusion", () => {
  expect(
    checkSource(
      "apps/cloud/services/grids/src/frontend/_components/permissions/ScopedPermissionEditor.tsx",
      '<PermissionEditor allowServiceAccounts={props.scope.type !== "customApp"} />',
    ),
  ).toHaveLength(1);
});

test("the template picker and its admin page cannot exclude service accounts", () => {
  for (const page of ["Templates", "admin-v2/Templates"]) {
    expect(
      checkSource(`apps/cloud/services/filesv2/src/frontend/${page}.tsx`, "<PermissionEditor allowServiceAccounts={false} />"),
    ).toHaveLength(1);
  }
});
