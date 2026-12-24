import { type AccessSubject, createPermissionContext } from "@k2b/cloud/server";
import { acceptanceProvider } from "../../../../../scripts/fixtures/code-acceptance-provider";
import { spacesCapabilities } from "./capabilities";
import { spaceRule } from "./permissions";
import { testAuthority } from "./permissions.test-fixture";
import { grantSpaceAccess, listSpaceAccess, revokeSpaceAccess } from "./service/access";

/** Load this app with its own aliases; Core never substitutes a reduced Spaces declaration. */
export const provider = {
  ...acceptanceProvider("spaces", spacesCapabilities),
  grant: grantSpaceAccess,
  revoke: revokeSpaceAccess,
  permission: ({ spaceId, subject }: { spaceId: string; subject: AccessSubject }) =>
    createPermissionContext(testAuthority(subject)).level(spaceRule, spaceId),
  accessList: listSpaceAccess,
};
