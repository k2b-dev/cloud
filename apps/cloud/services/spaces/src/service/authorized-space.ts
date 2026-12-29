import { type Authorized, authorizedId } from "@k2b/cloud/server";
import { spaceMember, spaceRule } from "../permissions";
import { spacesService } from "./index";

type Write = Authorized<typeof spaceRule, "write">;
type Admin = Authorized<typeof spaceRule, "admin">;

export const authorizedSpace = {
  detail: (proof: Authorized<typeof spaceRule, "read">) => spacesService.space.getDetail({ id: authorizedId(proof, spaceRule, "read") }),
  update: (proof: Write, input: Omit<Parameters<typeof spacesService.space.update>[0], "id">) =>
    spacesService.space.update({ ...input, id: authorizedId(proof, spaceRule, "write") }),
  remove: (proof: Admin) => spacesService.space.remove({ id: authorizedId(proof, spaceRule, "admin") }),
  regenerateICalToken: (proof: Admin) => spacesService.space.regenerateICalToken({ id: authorizedId(proof, spaceRule, "admin") }),
  setGitHubToken: (proof: Admin, token: string | null) =>
    spacesService.space.githubToken.set({ id: authorizedId(proof, spaceRule, "admin"), token }),
  createItem: (proof: Write, input: Omit<Parameters<typeof spacesService.item.create>[0], "spaceId">) =>
    spacesService.item.create({ ...input, spaceId: authorizedId(proof, spaceRule, "write") }),
  replayCreate: (proof: Write, input: Omit<Parameters<typeof spacesService.item.replayCreate>[0], "spaceId">) =>
    spacesService.item.replayCreate({ ...input, spaceId: authorizedId(proof, spaceRule, "write") }),
  updateItem: (proof: Write, input: Omit<Parameters<typeof spacesService.item.update>[0], "expectedSpaceId">) =>
    spacesService.item.update({ ...input, expectedSpaceId: authorizedId(proof, spaceRule, "write") }),
  removeRecurrence: (proof: Write, input: Omit<Parameters<typeof spacesService.item.removeRecurrence>[0], "expectedSpaceId">) =>
    spacesService.item.removeRecurrence({ ...input, expectedSpaceId: authorizedId(proof, spaceRule, "write") }),
  removeItem: (proof: Write, input: Omit<Parameters<typeof spacesService.item.remove>[0], "expectedSpaceId">) =>
    spacesService.item.remove({ ...input, expectedSpaceId: authorizedId(proof, spaceRule, "write") }),
  keys: (proof: Admin) => spacesService.access.apiKeys.list({ spaceId: authorizedId(proof, spaceRule, "admin") }),
  createKey: (proof: Admin, input: Omit<Parameters<typeof spacesService.access.apiKeys.create>[0], "spaceId">) =>
    spacesService.access.apiKeys.create({ ...input, spaceId: authorizedId(proof, spaceRule, "admin") }),
  revokeKey: (proof: Admin, input: Omit<Parameters<typeof spacesService.access.apiKeys.revoke>[0], "spaceId">) =>
    spacesService.access.apiKeys.revoke({ ...input, spaceId: authorizedId(proof, spaceRule, "admin") }),
  grants: (proof: Admin, input: Omit<Parameters<typeof spacesService.access.list>[0], "spaceId">) =>
    spacesService.access.list({ ...input, spaceId: authorizedId(proof, spaceRule, "admin") }),
  members: (proof: Authorized<typeof spaceMember, "read">) =>
    spacesService.access.list({ spaceId: authorizedId(proof, spaceMember, "read") }),
};
