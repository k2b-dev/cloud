import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { aiSkills } from "@k2b/cloud/ai";
import type { LocalUser } from "@k2b/cloud/contracts";
import type { RequestAuthority } from "@k2b/cloud/server";
import { ownAccountOfAdmin } from "../../../../../../scripts/fixtures/app-status";
import { managesAiPrincipalSearchTarget } from "./ai-principal-search-target";

const user: LocalUser = {
  id: "11111111-1111-4111-8111-111111111111",
  uid: "target-manager",
  roles: ["user"],
  provider: "local",
  profile: "user",
  givenname: "Target",
  sn: "Manager",
  displayName: "Target Manager",
  mail: null,
  avatarHash: null,
  ipa: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
};
const authority: RequestAuthority = {
  actor: { kind: "user", user },
  accessSubject: { type: "user", userId: user.id },
  credentialKind: "session",
  scopes: [],
};
const common = {
  id: "resource-id",
  shortId: "AI2568",
  name: "lookup",
  description: "Lookup fixture",
  revision: 1,
  createdAt: "2026-11-04T00:00:00.000Z",
  updatedAt: "2026-11-04T00:00:00.000Z",
};
const skill = {
  ...common,
  source: null,
  permission: "admin" as const,
  enabled: true,
  manualOnly: false,
  referenceCount: 0,
  instructions: "Test",
  extraFrontmatter: {},
  references: [],
};
afterEach(() => mock.restore());

const target = { type: "core.ai.skill", id: common.shortId };

test("a Skill uses the local service's current Manage decision", async () => {
  const read = spyOn(aiSkills, "getByShortId").mockResolvedValue(skill);
  expect(await managesAiPrincipalSearchTarget(target, authority)).toBe(true);
  expect(read).toHaveBeenCalledWith(common.shortId, authority, "admin", authority);
  read.mockResolvedValue(null);
  expect(await managesAiPrincipalSearchTarget(target, authority)).toBe(false);
  read.mockRejectedValue(new Error("Target unavailable"));
  expect(await managesAiPrincipalSearchTarget(target, authority)).toBe(false);
});

test("a Skill keeps existing Cloud-admin recovery, but only while it exists", async () => {
  const admin: RequestAuthority = { ...authority, actor: { kind: "user", user: { ...user, roles: ["user", "admin"] } } };
  const read = spyOn(aiSkills.admin, "getByShortId").mockResolvedValue({
    ...common,
    source: null,
    referenceCount: 0,
    accessCount: 0,
    adminCount: 0,
  });
  expect(await managesAiPrincipalSearchTarget(target, admin)).toBe(true);
  read.mockResolvedValue(null);
  expect(await managesAiPrincipalSearchTarget(target, admin)).toBe(false);
});

test("other apps use A2's reader; a mismatched AI subject gets no lookup", async () => {
  expect(await managesAiPrincipalSearchTarget({ type: "spaces.space", id: "space-1" }, authority)).toBeUndefined();
  // Core knows no Projects any more, so nobody finds people through one.
  expect(await managesAiPrincipalSearchTarget({ type: "core.ai.project", id: common.shortId }, authority)).toBeUndefined();
  const read = spyOn(aiSkills, "getByShortId");
  expect(
    await managesAiPrincipalSearchTarget(target, {
      ...authority,
      accessSubject: { type: "user", userId: "somebody-else" },
    }),
  ).toBe(false);
  expect(read).not.toHaveBeenCalled();
});

test("an account with rights of its own gets no lookup, also when its owner manages the target or is an administrator", async () => {
  const reads = [
    spyOn(aiSkills, "getByShortId").mockResolvedValue(skill),
    spyOn(aiProjects, "getByShortId").mockResolvedValue(project),
    spyOn(aiSkills.admin, "getByShortId"),
    spyOn(aiProjects.admin, "getByShortId"),
  ];
  for (const type of ["core.ai.skill", "core.ai.project"])
    expect(await managesAiPrincipalSearchTarget({ type, id: common.shortId }, ownAccountOfAdmin())).toBe(false);
  for (const read of reads) expect(read).not.toHaveBeenCalled();
});
