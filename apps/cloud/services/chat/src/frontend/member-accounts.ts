import { accessMessages } from "@k2b/cloud/access/ui";
import type { z } from "zod";
import type { chatMessages } from "../messages";
import type { MemberSchema, PermissionSchema } from "../service/contracts";

type Member = z.infer<typeof MemberSchema>;
type Words = ReturnType<typeof chatMessages.resolve>["t"];
export type AccountOwner = NonNullable<Member["serviceAccountOwner"]>;

/** What the pickers of a chat offer: people, groups, active accounts of the organization, and the viewer's own accounts. */
export const offeredMembers = {
  serviceAccountOwner: "organization",
  serviceAccountStatus: "active",
  ownAccounts: true,
  allowAuthenticated: false,
} as const;

const accessWords = (locale: string) => accessMessages.resolve([locale]).t;
const accountLabel = (owner: AccountOwner, t: Words): string =>
  ({ organization: t.organizationAccount, person: t.personAccount, object: t.objectAccount, code: t.codeAccount })[owner];
/** A chosen account in words. Among the accounts of people, a picker offers only the viewer's own. */
export const chosenAccountLabel = (owner: AccountOwner, t: Words, locale: string): string =>
  owner === "person" ? accessWords(locale).yourServiceAccount : accountLabel(owner, t);

/** What the reader of the list can do now. A guest adds no service account. */
export type MemberReader = { manages: boolean; guest: boolean };

/**
 * Whose account a member is, and why it gets nothing now, in the words of the access dialog. The name of a person, and
 * what makes the entry count again, stand there only while the reader manages the chat, also if the list is older.
 */
export const memberAccountLine = (member: Member, reader: MemberReader, t: Words, locale: string): string => {
  if (!member.serviceAccountOwner) return "";
  const words = accessWords(locale);
  const owner = reader.manages ? member.serviceAccountOwnerName : undefined;
  const whose = member.yours ? words.yourServiceAccount : owner ? words.belongsTo({ owner }) : accountLabel(member.serviceAccountOwner, t);
  if (!member.atRest) return whose;
  const until = member.yours ? canAddAgain(member, reader) && words.atRestUntilYou : owner && words.atRestUntil({ owner });
  return `${whose} · ${[words.atRestMark, until].filter(Boolean).join(" ")}`;
};

/** The owner of a paused account can give it access again while they manage the chat. The server refuses an account that is disabled. */
export const canAddAgain = (member: Member, reader: MemberReader): boolean =>
  reader.manages && !reader.guest && member.yours === true && member.atRest === true && !member.deactivated;

/**
 * The levels a member can get. Only people and accounts of the organization manage a chat. The entry does not name the
 * object of an account, so an account that manages its own chat keeps that level. A paused member has no level now.
 */
export const levelsOf = (member: Member): z.infer<typeof PermissionSchema>[] => {
  if (member.principal.type === "group" || member.atRest) return [];
  const manages =
    member.principal.type === "user" ||
    member.serviceAccountOwner === "organization" ||
    (member.serviceAccountOwner === "object" && member.permission === "admin");
  return manages ? ["read", "write", "admin"] : ["read", "write"];
};

/** Who can be a member of a new chat with the same people: nobody adds the service account of another person. */
export const canStartWith = (member: Member): boolean =>
  !member.deactivated && (member.serviceAccountOwner !== "person" || member.yours === true);
