import type { User } from "../contracts";
import { sql } from "../runtime/clients";
import type { AccessSubject } from "../server";
import type { AiResourceContext } from "./resource-authorization";
import { createAiShortId } from "./short-id";

/** Complete user actor for service fixtures; machine fixtures must supply their actual credential. */
export const userResourceContext = (
  subject: Extract<AccessSubject, { type: "user" }>,
  roles: User["roles"] = ["user"],
): AiResourceContext => ({
  accessSubject: subject,
  actor: {
    kind: "user",
    user: {
      id: subject.userId,
      uid: subject.userId,
      roles,
      provider: "local",
      profile: "user",
      givenname: "Test",
      sn: "User",
      displayName: "Test user",
      mail: null,
      avatarHash: null,
      ipa: null,
      accountExpires: null,
      lastLoginLocal: null,
      memberofGroup: [],
      memberofGroupIds: [],
      manages: [],
      managesGroupIds: [],
    },
  },
});

/** One grant on a row that a Project or a Skill owns; without a person, group or account it is for everyone signed in. */
export const insertFormerProjectGrant = async (
  projectId: string,
  principal: { userId?: string; groupId?: string; serviceAccountId?: string },
  permission: "read" | "write" | "admin",
): Promise<string> => {
  const { userId = null, groupId = null, serviceAccountId = null } = principal;
  const [grant] = await sql<{ id: string }[]>`INSERT INTO auth.access(user_id,group_id,service_account_id,authenticated_only,permission)
    VALUES(${userId}::uuid,${groupId}::uuid,${serviceAccountId}::uuid,${!userId && !groupId && !serviceAccountId},${permission}) RETURNING id`;
  await sql`INSERT INTO ai.project_access(project_id,access_id,short_id) VALUES(${projectId}::uuid,${grant!.id}::uuid,${createAiShortId()})`;
  return grant!.id;
};

/** The words of a former Project, each in another of its tables. No answer may hold one of them. */
export const FORMER_PROJECT_WORDS = /Messe Hannover|Reimen|Hausregeln|vormittags|vertrag\.txt|Vertragsstrafe|Packliste|project-model/;

/**
 * A Project as an installation still stores it. Nothing in the product creates or reads one any more (#7307), so its rows
 * come from here.
 */
export const insertFormerProject = async (grants: Record<string, "read" | "write" | "admin"> = {}) => {
  const shortId = createAiShortId();
  const [row] = await sql<{ id: string }[]>`INSERT INTO ai.projects(short_id,name,instructions,default_model)
    VALUES(${shortId},'Messe Hannover','Antworte in Reimen.','{"id":"project-model"}') RETURNING id`;
  const { id } = row!;
  await sql`INSERT INTO ai.project_knowledge(short_id,project_id,title,content)
    VALUES(${createAiShortId()},${id}::uuid,'Hausregeln','Lieferung nur vormittags.')`;
  await sql`INSERT INTO ai.project_files(short_id,project_id,path,media_type,bytes,size)
    VALUES(${createAiShortId()},${id}::uuid,'vertrag.txt','text/plain',convert_to('Vertragsstrafe','UTF8'),14)`;
  await sql`INSERT INTO ai.project_resource_refs(short_id,project_id,resource_type,resource_id,label)
    VALUES(${createAiShortId()},${id}::uuid,'spaces.space','Spc001','Packliste')`;
  for (const [userId, permission] of Object.entries(grants)) await insertFormerProjectGrant(id, { userId }, permission);
  return { id, shortId };
};
