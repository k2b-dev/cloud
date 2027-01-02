import type { SQL, SQLQuery } from "bun";
import { listApps } from "../_internal/registry";
import { isAccountOfObject, isOrganizationAccount, isOwnAccountOfPerson } from "../access/service-account-facts";
import { AuthenticatedPrincipalSchema, type ServiceAccountAccess, type ServiceAccountOwnerWord } from "../contracts/shared";
import { sql } from "../runtime/clients";
import type { RequestAuthority } from "../server/middleware/auth";
import {
  type AccessSubject,
  accessAtRest,
  buildAccessPrincipalCondition,
  checkNewAccess,
  createAccess,
  deleteAccess,
  ensureManagerRemains,
  lockAccessMutationAuthority,
  type PermissionLevel,
  type Principal,
  renewAccess,
  updateAccess,
} from "../server/services/access";
import { resolveDisplayNames } from "../server/services/access-display";
import { accessRevision } from "../server/services/access-revision";
import { authorizedId, createPermissionContext, defineFactLoader, defineRule } from "../server/services/permission-context";
import { serviceAccountOwnerWordSql } from "../services/accounts/group-sql";
import { evaluateAppAccess, usableAppIds } from "../services/app-access";
import { logger } from "../services/logging";
import { toPgTextArray, toPgUuidArray } from "../services/postgres";
import { mountAiSkillFilePath } from "./file-mount";
import { authorizeProject, lockProject, projectAccessMatch, projectIdFor } from "./projects";
import {
  AiAccessRefusedError,
  type AiResourceContext,
  accessChanged,
  aiProjectPermissionCap,
  aiResourceAccessSubject,
  aiResourceApp,
  aiResourcePermissionCap,
  authorityFor,
  requireAiResourceCreation,
} from "./projects-authorization";
import { AI_SHORT_ID_PATTERN, withAiShortIdForDb } from "./short-id";
import { type AiSkillContent, appSkillStatus, contentHash } from "./skill-content";
import {
  type AiSkillExtraFrontmatter,
  type AiSkillReferenceInput,
  aiSkillLoadTools,
  isAiSkillManualOnly,
  mountAiSkillInstructionLinks,
  validateAiSkillDescription,
  validateAiSkillExtraFrontmatter,
  validateAiSkillInstructions,
  validateAiSkillName,
  validateAiSkillReferences,
} from "./skill-format";
import { serializeAiSkillMarkdown, splitAiSkillMarkdown } from "./skill-markdown";
import { aiSkillSearchSql, withAiSkillSearch } from "./skill-search";
import type { AiSkillFileToolContent, AiSkillFileToolStat } from "./types";

export type AiSkillPermission = Exclude<PermissionLevel, "none">;

export type AiSkillReference = AiSkillReferenceInput;

export type AiSkillSummary = {
  source: { appId: string; appName: string; appIcon?: string } | null;
  /** Optional Tabler icon name from the Skill's cloud-icon frontmatter. */
  icon?: string;
  id: string;
  shortId: string;
  name: string;
  description: string;
  permission: AiSkillPermission;
  enabled: boolean;
  manualOnly: boolean;
  revision: number;
  referenceCount: number;
  createdAt: string;
  updatedAt: string;
};

export type AiSkill = AiSkillSummary & {
  instructions: string;
  extraFrontmatter: AiSkillExtraFrontmatter;
  references: AiSkillReference[];
};

export type AiSkillAccess = {
  id: string;
  shortId: string;
  principal: Principal;
  permission: AiSkillPermission;
  displayName?: string;
  avatarHash?: string | null;
  /** Whose account a `service_account` principal is, see `AccessEntry.serviceAccountOwner`. */
  serviceAccountOwner?: ServiceAccountOwnerWord;
  /** Whether it acts with all rights of its person, see `AccessEntry.serviceAccountAccess`. */
  serviceAccountAccess?: ServiceAccountAccess;
  /** The entry gives nothing now, see `AccessEntry.atRest`. */
  atRest?: true;
  createdAt: string;
};

export type AiSkillAdminListItem = {
  revision: number;
  source: {
    appId: string;
    appName: string;
    status: "current" | "modified" | "update_available";
    available: boolean;
    /** Content hash of the app's latest version; reset requires it. Null until the app publishes after the upgrade. */
    appVersion: string | null;
  } | null;
  id: string;
  shortId: string;
  name: string;
  description: string;
  referenceCount: number;
  accessCount: number;
  adminCount: number;
  createdAt: string;
  updatedAt: string;
};

export type AiSkillAdminSummary = {
  total: number;
  unmanaged: number;
  totalAccess: number;
};

export type AiLoadedSkillSnapshot = {
  name: string;
  description: string;
  revision: number;
  instructions: string;
  files: { path: string; content: string }[];
  /** Tools the pinned SKILL.md lists in `load-tools`; load_skill makes them callable with it. */
  loadTools: string[];
  loadedAt: string;
};

export type SkillRow = {
  id: string;
  short_id: string;
  managed_key: string | null;
  name: string;
  description: string;
  instructions: string;
  extra_frontmatter: AiSkillExtraFrontmatter | string;
  revision: number;
  created_at: Date | string;
  updated_at: Date | string;
};

type SkillAccessRow = {
  short_id: string;
  user_id: string | null;
  group_id: string | null;
  service_account_id: string | null;
  authenticated_only: boolean;
  permission: AiSkillPermission;
  created_at: Date | string;
  display_name: string | null;
  avatar_hash: string | null;
  service_account_access: ServiceAccountAccess | null;
  service_account_owner_word: ServiceAccountOwnerWord | null;
  at_rest: boolean;
};

type SkillSummaryRow = Pick<SkillRow, "id" | "short_id" | "name" | "description" | "revision" | "created_at" | "updated_at"> & {
  app_id: string | null;
  app_name: string | null;
  permission: AiSkillPermission;
  reference_count: number;
  enabled: boolean;
  manual_only: boolean;
  icon: string | null;
};

type AdminSkillRow = SkillRow & {
  app_id: string | null;
  app_name: string | null;
  source_hash: string | null;
  applied_hash: string | null;
  available: boolean;
  content_references: AiSkillReference[] | string;
  reference_count: number;
  access_count: number;
  admin_count: number;
};

type SnapshotRow = {
  skill_name: string;
  description: string;
  revision: number;
  instructions: string;
  files: { path: string; content: string }[] | string;
  loaded_at: Date | string;
};

export class AiSkillAppForbiddenError extends Error {
  constructor(appName: string) {
    super(`This Skill comes from the app ${appName}. A Cloud administrator can override it under Administration > AI Skills.`);
    this.name = "AiSkillAppForbiddenError";
  }
}

export class AiSkillLastAdminError extends Error {
  constructor() {
    super("A skill must keep at least one admin access entry.");
    this.name = "AiSkillLastAdminError";
  }
}

export class AiSkillRevisionConflictError extends Error {
  constructor(message = "This skill changed after it was opened. Reload it before saving.") {
    super(message);
    this.name = "AiSkillRevisionConflictError";
  }
}

export class AiSkillInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AiSkillInputError";
  }
}

/** Cloud could not ask the app that owns the Skill, so this is no answer about access: trying again can help. */
export class AiSkillAccessUnknownError extends Error {
  constructor() {
    super("Skill access could not be checked. Try again.");
    this.name = "AiSkillAccessUnknownError";
  }
}

const iso = (value: Date | string): string => (value instanceof Date ? value.toISOString() : new Date(value).toISOString());

const jsonObject = (value: AiSkillExtraFrontmatter | string): AiSkillExtraFrontmatter =>
  typeof value === "string" ? (JSON.parse(value) as AiSkillExtraFrontmatter) : value;

const snapshotFiles = (value: SnapshotRow["files"]): { path: string; content: string }[] =>
  typeof value === "string" ? (JSON.parse(value) as { path: string; content: string }[]) : value;

const aiResourceUserId = (input: AiResourceContext | null): string | null => {
  const subject = aiResourceAccessSubject(input);
  return subject?.type === "user" ? subject.userId : null;
};

const principalForSubject = (input: AiResourceContext): Principal => {
  const subject = aiResourceAccessSubject(input)!;
  return subject.type === "user"
    ? { type: "user", userId: subject.userId }
    : { type: "service_account", serviceAccountId: subject.serviceAccountId };
};

const accessMatch = (input: AiResourceContext | null, audience: SkillAudience): SQLQuery => {
  const subject = aiResourceAccessSubject(input);
  return subject === null || (aiResourcePermissionCap(input) === "none" && audience.brokerReadAppIds.length === 0)
    ? sql`FALSE`
    : buildAccessPrincipalCondition({
        subject,
        columns: {
          userId: sql`access.user_id`,
          groupId: sql`access.group_id`,
          serviceAccountId: sql`access.service_account_id`,
          authenticatedOnly: sql`access.authenticated_only`,
          basisId: sql`access.basis_id`,
          basisInherited: sql`access.basis_inherited`,
          // A Skill has no public entry, see `AuthenticatedPrincipalSchema`.
          permission: null,
        },
      });
};

export const getRow = async (skillId: string, db: SQL = sql): Promise<SkillRow | null> =>
  (await db<SkillRow[]>`SELECT * FROM ai.skills WHERE id = ${skillId}::uuid`)[0] ?? null;

const getRowByShortId = async (shortId: string, db: SQL = sql): Promise<SkillRow | null> =>
  (await db<SkillRow[]>`SELECT * FROM ai.skills WHERE short_id = ${shortId}`)[0] ?? null;

const getRowByName = async (name: string, db: SQL = sql): Promise<SkillRow | null> =>
  (await db<SkillRow[]>`SELECT * FROM ai.skills WHERE name = ${name}`)[0] ?? null;

/**
 * Resolve before opening a transaction: role lookup uses its own pool connection, and a transaction that waits for a
 * second connection can exhaust the pool under concurrent requests.
 */
type SkillAudience = {
  guest: boolean;
  roles: readonly string[];
  usableAppIds: readonly string[];
  declaredAppIds: readonly string[];
  brokerReadAppIds: readonly string[];
  /** Registered apps whose access rule gave an answer. Any other app is neither usable nor refused. */
  answeredAppIds: readonly string[];
};
const subjectRoles = async (subject: AiResourceContext | null, authority: RequestAuthority | null = null): Promise<SkillAudience> => {
  const actor = authority?.actor ?? subject?.actor;
  const roles = actor?.kind === "user" ? actor.user.roles : (actor?.delegatedUser?.roles ?? []);
  const apps = await listApps().catch(() => {
    logger("ai:skills").warn("App registry unavailable; app Skills are unavailable");
    return [];
  });
  // Registry Skill summaries are optional. Existing app Skills remain readable
  // through their persisted ownership and grants even without that summary.
  const unanswered = new Set<string>();
  const usable = [...(await usableAppIds(authority, apps, { onUnavailable: (appId) => unanswered.add(appId) }))];
  const resourceActor = subject?.actor;
  // App Skill brokers support independent machines, including resource bindings.
  // Keep identity matching and credential checks even for legacy undeclared apps.
  const brokerAuthority: RequestAuthority | null =
    authority &&
    resourceActor?.kind === "service_account" &&
    !resourceActor.delegatedUser &&
    (isOrganizationAccount(resourceActor.serviceAccount) || isAccountOfObject(resourceActor.serviceAccount)) &&
    subject?.accessSubject.type === "service_account" &&
    subject.accessSubject.serviceAccountId === resourceActor.serviceAccount.id
      ? { ...authority, actor: resourceActor, accessSubject: subject.accessSubject, scopes: resourceActor.scopes }
      : null;
  return {
    roles,
    guest: (actor?.kind === "user" ? actor.user : actor?.delegatedUser)?.profile === "guest",
    usableAppIds: usable,
    declaredAppIds: apps.filter((app) => app.access !== undefined).map((app) => app.id),
    brokerReadAppIds: usable.filter(
      (id) =>
        evaluateAppAccess(authority, { id, access: { kind: "signedIn" } }) &&
        evaluateAppAccess(brokerAuthority, { id, access: { kind: "signedIn" } }),
    ),
    answeredAppIds: apps.filter((app) => !unanswered.has(app.id)).map((app) => app.id),
  };
};

/** Whether a refused Skill may only look refused: only an app that is there and answered can say no, however long it is away. */
const skillAccessUnknown = async (skillId: string, roles: SkillAudience, db: SQL): Promise<boolean> => {
  const [app] = await db<{ app_id: string; available: boolean }[]>`
    SELECT app_id, available FROM ai.app_skills WHERE skill_id = ${skillId}::uuid`;
  return app !== undefined && !(app.available && roles.answeredAppIds.includes(app.app_id));
};

// App access applies to every grant; the older navigation audience keeps its legacy grant behavior.
const effectivePermission = (skillId: SQLQuery, subject: AiResourceContext | null, roles: SkillAudience) => {
  const account = subject?.actor?.kind === "service_account" ? subject.actor.serviceAccount : null;
  const ofApp = sql`EXISTS (SELECT 1 FROM ai.app_skills app WHERE app.skill_id=${skillId})`;
  return sql`
  SELECT CASE
    WHEN permission = 'none' THEN permission
    -- The account of an object only reads the Skill of an app, whatever level was shared with it.
    WHEN ${aiResourcePermissionCap(subject)} = 'none' OR (${account !== null && isAccountOfObject(account)} AND ${ofApp}) THEN
      CASE WHEN EXISTS (
        SELECT 1 FROM ai.app_skills app WHERE app.skill_id=${skillId}
          AND app.app_id = ANY(${toPgTextArray([...roles.brokerReadAppIds])}::text[])
      ) THEN 'read'::auth.permission_level ELSE 'none'::auth.permission_level END
    WHEN ${aiResourcePermissionCap(subject)} = 'read' THEN 'read'::auth.permission_level
    WHEN ${aiResourcePermissionCap(subject)} = 'write' AND permission = 'admin' THEN 'write'::auth.permission_level
    ELSE permission END AS permission FROM (
    SELECT access.permission, (access.user_id IS NOT NULL OR access.group_id IS NOT NULL OR access.service_account_id IS NOT NULL) AS direct
      FROM ai.skill_access link JOIN auth.access access ON access.id=link.access_id
      WHERE link.skill_id=${skillId} AND ${accessMatch(subject, roles)}
    UNION ALL
    -- An installed app Skill's signed-in row is its app's audience (app-skill-store), not a share with people: a
    -- machine the app's access rule admits keeps reading it. Shared Skills follow the people-only tier, and an account
    -- of a person with rights of its own needs an entry of its own.
    SELECT access.permission, false AS direct FROM ai.skill_access link
      JOIN auth.access access ON access.id=link.access_id
      JOIN ai.app_skills app ON app.skill_id=link.skill_id
      WHERE link.skill_id=${skillId} AND access.authenticated_only AND access.permission <> 'none'
        AND ${aiResourceAccessSubject(subject)?.type === "service_account" && !(account && isOwnAccountOfPerson(account))}
    UNION ALL
    SELECT 'read'::auth.permission_level, false AS direct FROM ai.project_skills link
      JOIN ai.project_access project_access ON project_access.project_id=link.project_id
      JOIN auth.access access ON access.id=project_access.access_id
      WHERE link.skill_id=${skillId} AND access.permission <> 'none' AND ${accessMatch(subject, roles)}
        -- An account to which Projects are closed reads through them at most what an app brings along.
        AND (${aiProjectPermissionCap(subject) !== "none"} OR ${ofApp})
  ) grants WHERE NOT EXISTS (
    SELECT 1 FROM ai.app_skills app WHERE app.skill_id=${skillId}
      AND (NOT app.available OR NOT(app.app_id = ANY(${toPgTextArray([...roles.usableAppIds])}::text[])) OR (NOT (app.app_id = ANY(${toPgTextArray([...roles.declaredAppIds])}::text[])) AND NOT grants.direct AND app.required_roles IS NOT NULL AND NOT(app.required_roles && ${toPgTextArray([...roles.roles])}::text[])))
  ) ORDER BY CASE permission WHEN 'admin' THEN 3 WHEN 'write' THEN 2 WHEN 'read' THEN 1 ELSE 0 END DESC LIMIT 1
`;
};

// Keep the app audience, direct grants and project inheritance identical to the list predicate.
const skillGrants = defineFactLoader<string, PermissionLevel, SkillAudience>({
  name: "ai.skill",
  canonicalize: (id) => (/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id) ? id.toLowerCase() : null),
  load: async (authority, ids, db, roles) => {
    const rows = await db<{ id: string; permission: PermissionLevel }[]>`
      SELECT requested.id, access.permission
      FROM unnest(${toPgUuidArray([...ids])}::uuid[]) requested(id)
      JOIN LATERAL (${effectivePermission(sql`requested.id`, authority, roles)}) access ON true`;
    return new Map(rows.map((row) => [row.id, row.permission]));
  },
});
const skillRule = defineRule({ name: "ai.skill", loader: skillGrants, decide: (level) => level });

const authorizeSkill = async (
  skillId: string,
  subject: AiResourceContext | null,
  required: AiSkillPermission,
  db: SQL,
  roles: SkillAudience,
) => {
  if (!subject) return null;
  let app: string | undefined = aiResourceApp(subject);
  // Broker credentials may read an installed Skill only within the owning app's verified audience.
  if (aiResourcePermissionCap(subject) === "none") {
    if (!roles.brokerReadAppIds.length) return null;
    const [owner] = await db<{ app_id: string }[]>`SELECT app_id FROM ai.app_skills WHERE skill_id=${skillId}::uuid`;
    if (!owner || !roles.brokerReadAppIds.includes(owner.app_id)) return null;
    app = owner.app_id;
  }
  const permissions = createPermissionContext(authorityFor(subject), { db, entry: roles, app });
  const result = await permissions.require(skillRule, skillId, required);
  if (result.ok) return { id: authorizedId(result.data, skillRule, required), permissions };
  if (required !== "read" && (await permissions.require(skillRule, skillId, "read")).ok) {
    const [source] = await db<{ app_name: string }[]>`SELECT app_name FROM ai.app_skills WHERE skill_id=${skillId}::uuid`;
    if (source) throw new AiSkillAppForbiddenError(source.app_name);
  }
  return null;
};

const enabledFor = async (skillId: string, subject: AiResourceContext | null, db: SQL = sql): Promise<boolean> => {
  const accessSubject = aiResourceAccessSubject(subject);
  if (accessSubject?.type !== "user") return true;
  const [disabled] = await db<{ disabled: boolean }[]>`
    SELECT true AS disabled
    FROM ai.skill_user_disabled
    WHERE skill_id = ${skillId}::uuid AND user_id = ${aiResourceUserId(subject)}::uuid
  `;
  return !disabled;
};

export const listReferences = async (skillId: string, db: SQL = sql): Promise<AiSkillReference[]> =>
  db<AiSkillReference[]>`
    SELECT path, content FROM ai.skill_references
    WHERE skill_id = ${skillId}::uuid
    ORDER BY path
  `;

const skillIcon = (value: unknown) => (typeof value === "string" && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value) ? { icon: value } : {});

const toSkill = async (
  row: SkillRow,
  subject: AiResourceContext | null,
  db: SQL,
  roles: SkillAudience,
  required: AiSkillPermission = "read",
): Promise<AiSkill | null> => {
  const access = await authorizeSkill(row.id, subject, required, db, roles);
  if (!access) return null;
  const { id, permissions } = access;
  const permission = await permissions.level(skillRule, id);
  if (permission === "none") return null;
  const references = await listReferences(id, db);
  const extraFrontmatter = jsonObject(row.extra_frontmatter);
  const [source] = await db<
    { appId: string; appName: string }[]
  >`SELECT app_id AS "appId", app_name AS "appName" FROM ai.app_skills WHERE skill_id=${id}::uuid`;
  return {
    source: source ?? null,
    id,
    shortId: row.short_id,
    name: row.name,
    description: row.description,
    instructions: row.instructions,
    extraFrontmatter,
    ...skillIcon(extraFrontmatter["cloud-icon"]),
    manualOnly: isAiSkillManualOnly(extraFrontmatter),
    references,
    referenceCount: references.length,
    permission,
    enabled: await enabledFor(id, subject, db),
    revision: Number(row.revision),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
};

const requireSkill = async (
  row: SkillRow | null,
  subject: AiResourceContext | null,
  required: AiSkillPermission,
  db: SQL,
  roles: SkillAudience,
): Promise<AiSkill | null> => {
  return row ? toSkill(row, subject, db, roles, required) : null;
};

// Transaction callers need grant state only; presentation may use other connections and registry I/O.
const listSkillAccess = async (skillId: string, db: SQL = sql): Promise<AiSkillAccess[]> => {
  const rows = await db<SkillAccessRow[]>`
    SELECT skill_access.short_id, a.user_id, a.group_id, a.service_account_id, a.authenticated_only,
           a.permission, a.created_at, ${accessAtRest()} AS at_rest,
           COALESCE(NULLIF(users.display_name, ''), users.uid, groups.name) AS display_name,
           users.avatar_hash, service_accounts.account_access AS service_account_access,
           ${serviceAccountOwnerWordSql(sql`service_accounts`)} AS service_account_owner_word
    FROM ai.skill_access skill_access
    JOIN auth.access a ON a.id = skill_access.access_id
    LEFT JOIN auth.users users ON users.id = a.user_id
    LEFT JOIN auth.groups groups ON groups.id = a.group_id
    LEFT JOIN auth.service_accounts service_accounts ON service_accounts.id = a.service_account_id
    WHERE skill_access.skill_id = ${skillId}::uuid
    ORDER BY a.created_at, a.id
  `;
  return rows.map((row) => ({
    id: row.short_id,
    shortId: row.short_id,
    principal: row.user_id
      ? { type: "user", userId: row.user_id }
      : row.group_id
        ? { type: "group", groupId: row.group_id }
        : row.service_account_id
          ? { type: "service_account", serviceAccountId: row.service_account_id }
          : row.authenticated_only
            ? { type: "authenticated" }
            : { type: "public" },
    permission: row.permission,
    displayName: row.display_name ?? undefined,
    ...(row.user_id ? { avatarHash: row.avatar_hash } : {}),
    ...(row.service_account_owner_word ? { serviceAccountOwner: row.service_account_owner_word } : {}),
    ...(row.service_account_access ? { serviceAccountAccess: row.service_account_access } : {}),
    ...(row.at_rest ? { atRest: true as const } : {}),
    createdAt: iso(row.created_at),
  }));
};

const readSkillAccess = async (skillId: string, shortId: string, db: SQL): Promise<AiSkillAccess> => {
  const entry = (await listSkillAccess(skillId, db)).find((item) => item.shortId === shortId);
  if (!entry) throw new Error("Failed to read the skill access entry.");
  return entry;
};

type SkillGrant = { principal: Principal; permission: AiSkillPermission };

/** What the grant itself and its preview ask about an account of a person. */
const ownAccountAtSkill = (skillId: string, requestedBy: AccessSubject | null) => ({
  resourceAccess: { own: sql`SELECT access_id FROM ai.skill_access WHERE skill_id = ${skillId}::uuid`, inherited: null },
  requestedBy,
});

/**
 * Every way to share a Skill ends here. The grant of an account of a person with rights of its own rests on the entry
 * through which that person manages this Skill. A Project gives only "View" on its Skills, so managing one is no reason to
 * share them. `requestedBy` is the access subject of the request, or `null` if nobody asks.
 */
export const createSkillAccess = async (
  skillId: string,
  input: SkillGrant,
  requestedBy: AccessSubject | null,
  db: SQL,
): Promise<AiSkillAccess> => {
  AuthenticatedPrincipalSchema.parse(input.principal);
  const ownAccount = ownAccountAtSkill(skillId, requestedBy);
  if (input.principal.type === "service_account") {
    const [known] = await db<{ id: string; short_id: string }[]>`
      SELECT a.id, skill_access.short_id FROM ai.skill_access skill_access JOIN auth.access a ON a.id = skill_access.access_id
      WHERE skill_access.skill_id = ${skillId}::uuid AND a.service_account_id = ${input.principal.serviceAccountId}::uuid
        AND a.basis_id IS NOT NULL`;
    if (known) {
      const renewed = await renewAccess({ id: known.id, permission: input.permission, ...ownAccount }, db);
      if (!renewed.ok) throw new AiAccessRefusedError(renewed.error);
      return readSkillAccess(skillId, known.short_id, db);
    }
  }
  const created = await createAccess({ ...input, ...ownAccount }, db);
  if (!created.ok) throw new AiAccessRefusedError(created.error);
  let shortId = "";
  try {
    await withAiShortIdForDb(db, "idx_ai_skill_access_short_id", (attempt, candidate) => {
      shortId = candidate;
      return attempt`
        INSERT INTO ai.skill_access (skill_id, access_id, short_id)
        VALUES (${skillId}::uuid, ${created.data.id}::uuid, ${candidate})
      `;
    });
  } catch (error) {
    await deleteAccess({ id: created.data.id }, db);
    throw error;
  }
  return readSkillAccess(skillId, shortId, db);
};

const checkAccessRevision = async (skillId: string, expected: string | undefined, db: SQL) => {
  if (expected !== undefined && accessRevision(await listSkillAccess(skillId, db)) !== expected) throw new AiSkillRevisionConflictError();
};

const updateSkillAccess = async (skillId: string, accessId: string, permission: AiSkillPermission, db: SQL): Promise<boolean> => {
  const [bound] = await db<{ id: string }[]>`
    SELECT access.id
    FROM ai.skill_access skill_access
    JOIN auth.access access ON access.id = skill_access.access_id
    WHERE skill_access.skill_id = ${skillId}::uuid AND skill_access.short_id = ${accessId}
  `;
  if (!bound) return false;
  const before = await listSkillAccess(skillId, db);
  const guarded = ensureManagerRemains({
    before,
    after: before.map((entry) => (entry.shortId === accessId ? { ...entry, permission } : entry)),
  });
  if (!guarded.ok) throw new AiSkillLastAdminError();
  return accessChanged(await updateAccess({ id: bound.id, permission }, db));
};

const revokeSkillAccess = async (skillId: string, accessId: string, db: SQL): Promise<boolean> => {
  const [bound] = await db<{ access_id: string }[]>`
    SELECT skill_access.access_id
    FROM ai.skill_access skill_access
    JOIN auth.access access ON access.id = skill_access.access_id
    WHERE skill_access.skill_id = ${skillId}::uuid AND skill_access.short_id = ${accessId}
  `;
  if (!bound) return false;
  const before = await listSkillAccess(skillId, db);
  const guarded = ensureManagerRemains({ before, after: before.filter((entry) => entry.shortId !== accessId) });
  if (!guarded.ok) throw new AiSkillLastAdminError();
  const deleted = await deleteAccess({ id: bound.access_id }, db);
  if (!deleted.ok) throw new Error(deleted.error.message);
  return true;
};

const validatedFields = (input: {
  name: string;
  description: string;
  instructions: string;
  extraFrontmatter?: AiSkillExtraFrontmatter;
  references?: readonly AiSkillReferenceInput[];
}) => {
  try {
    return {
      name: validateAiSkillName(input.name),
      description: validateAiSkillDescription(input.description),
      instructions: validateAiSkillInstructions(input.instructions),
      extraFrontmatter: validateAiSkillExtraFrontmatter(input.extraFrontmatter),
      references: validateAiSkillReferences(input.references ?? []),
    };
  } catch (error) {
    if (error instanceof Error) throw new AiSkillInputError(error.message);
    throw error;
  }
};

export const rowContentHash = async (row: SkillRow, db: SQL = sql): Promise<string> =>
  contentHash({
    name: row.name,
    description: row.description,
    instructions: row.instructions,
    extraFrontmatter: jsonObject(row.extra_frontmatter),
    references: await listReferences(row.id, db),
  });

export const replaceSkillContent = async (row: SkillRow, fields: AiSkillContent, db: SQL): Promise<void> => {
  await db`UPDATE ai.skills SET name = ${fields.name}, description = ${fields.description},
    instructions = ${fields.instructions}, extra_frontmatter = (${JSON.stringify(fields.extraFrontmatter)}::text)::jsonb,
    revision = revision + 1, updated_at = now() WHERE id = ${row.id}::uuid`;
  await db`DELETE FROM ai.skill_references WHERE skill_id = ${row.id}::uuid`;
  for (const ref of fields.references)
    await db`INSERT INTO ai.skill_references (skill_id, path, content) VALUES (${row.id}::uuid, ${ref.path}, ${ref.content})`;
};

const skillSearchPattern = (search?: string): string | null => {
  const value = search?.trim().toLowerCase();
  return value ? `%${value.replace(/[\\%_]/g, (char) => `\\${char}`)}%` : null;
};

const toAdminSkill = (row: AdminSkillRow): AiSkillAdminListItem => {
  const hash = contentHash({
    name: row.name,
    description: row.description,
    instructions: row.instructions,
    extraFrontmatter: jsonObject(row.extra_frontmatter),
    references: snapshotFiles(row.content_references),
  });
  return {
    revision: Number(row.revision),
    source:
      row.app_id && row.app_name
        ? {
            appId: row.app_id,
            appName: row.app_name,
            status: appSkillStatus(hash, row.source_hash, row.applied_hash),
            appVersion: row.source_hash,
            available: row.available,
          }
        : null,
    id: row.id,
    shortId: row.short_id,
    name: row.name,
    description: row.description,
    referenceCount: Number(row.reference_count),
    accessCount: Number(row.access_count),
    adminCount: Number(row.admin_count),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
};

const skillSnapshotFiles = (skill: AiSkill): { path: string; content: string }[] => [
  {
    path: `${skill.name}/SKILL.md`,
    content: serializeAiSkillMarkdown(skill),
  },
  ...skill.references.map((reference) => ({ path: `${skill.name}/${reference.path}`, content: reference.content })),
];

type SkillListOptions = {
  authority?: RequestAuthority | null;
  name?: string;
  /** Only these Skills, by short ID, such as the ones a person recently sent. */
  shortIds?: readonly string[];
  query?: string;
  enabledOnly?: boolean;
  modelInvocableOnly?: boolean;
  limit?: number;
};
async function listSkillSummaries(
  subject: AiResourceContext | null,
  options: SkillListOptions & {
    project?: { id: string; linked: boolean };
    manageOnly?: boolean;
    offset?: number;
  } = {},
): Promise<AiSkillSummary[]> {
  const roles = await subjectRoles(subject, options.authority);
  const userId = aiResourceUserId(subject);
  const query = (options.query ?? "").trim().slice(0, 200);
  const limit = Math.max(1, Math.min(201, options.limit ?? 200));
  const rows = await withAiSkillSearch(query, async (bm25) => {
    const search = aiSkillSearchSql(query, bm25);
    return sql<SkillSummaryRow[]>`
    SELECT skill.id, skill.short_id, skill.name, skill.description, skill.revision, skill.created_at, skill.updated_at,
           app_skill.app_id, app_skill.app_name, access.permission,
           count(DISTINCT reference.path)::int AS reference_count,
           (disabled.user_id IS NULL) AS enabled, manual_only,
           CASE WHEN jsonb_typeof(skill.extra_frontmatter -> 'cloud-icon') = 'string' THEN skill.extra_frontmatter ->> 'cloud-icon' END AS icon
    FROM ai.skills skill
    CROSS JOIN LATERAL (SELECT COALESCE(skill.extra_frontmatter -> 'disable-model-invocation' = 'true'::jsonb, false) AS manual_only) invocation
    LEFT JOIN ai.app_skills app_skill ON app_skill.skill_id=skill.id
    JOIN LATERAL (${effectivePermission(sql`skill.id`, subject, roles)}) access ON true
    LEFT JOIN ai.skill_references reference ON reference.skill_id = skill.id
    LEFT JOIN ai.skill_user_disabled disabled
      ON disabled.skill_id = skill.id AND disabled.user_id = ${userId}::uuid
    WHERE access.permission <> 'none'
      AND (NOT ${roles.guest} OR skill.name <> 'code-authoring')
      AND ${options.name === undefined ? sql`true` : sql`skill.name = ${options.name}`}
      AND ${options.shortIds === undefined ? sql`true` : sql`skill.short_id = ANY(${toPgTextArray([...options.shortIds])}::text[])`}
      AND (${!options.manageOnly} OR access.permission='admin')
      AND ${options.project ? sql`EXISTS(SELECT 1 FROM ai.project_skills link WHERE link.skill_id=skill.id AND link.project_id=${options.project.id}::uuid) = ${options.project.linked}` : sql`true`}
      AND (${!options.modelInvocableOnly} OR NOT manual_only)
      AND (${!options.enabledOnly} OR disabled.user_id IS NULL) AND ${search.matches}
    GROUP BY skill.id, app_skill.key, disabled.user_id, access.permission, manual_only
    ORDER BY ${search.rank} DESC, ${search.textRank} DESC, skill.name, skill.id
    LIMIT ${limit} OFFSET ${options.offset ?? 0}
  `;
  });
  return rows.map((row) => ({
    source: row.app_id && row.app_name ? { appId: row.app_id, appName: row.app_name } : null,
    id: row.id,
    shortId: row.short_id,
    name: row.name,
    description: row.description,
    permission: row.permission,
    revision: Number(row.revision),
    referenceCount: Number(row.reference_count),
    enabled: row.enabled,
    ...skillIcon(row.icon),
    manualOnly: row.manual_only,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  }));
}

async function linkedSkillProjects(skillId: string, subject: AiResourceContext | null) {
  const match = projectAccessMatch(subject);
  return sql<{ projectId: string; shortId: string | null; name: string | null }[]>`
    SELECT link.project_id AS "projectId", project.short_id AS "shortId",project.name
    FROM ai.project_skills link
    LEFT JOIN ai.projects project ON project.id=link.project_id AND EXISTS (
      SELECT 1 FROM ai.project_access grants JOIN auth.access access ON access.id=grants.access_id
      WHERE grants.project_id=project.id AND access.permission <> 'none' AND ${match}
    )
    WHERE link.skill_id=${skillId}::uuid ORDER BY link.project_id`;
}

export type AiConversationSkillUse = { name: string; description: string; turns: number; lastLoadedAt: string };

const listSkillTurnFiles = async (
  turnId: string,
  subject: AiResourceContext | null,
  roles: SkillAudience,
): Promise<AiSkillFileToolStat[]> => {
  const userId = aiResourceUserId(subject);
  const rows = await sql<SnapshotRow[]>`
      SELECT DISTINCT snapshot.skill_name, snapshot.description, snapshot.revision, snapshot.instructions,
             snapshot.files, snapshot.loaded_at
      FROM ai.turn_skill_snapshots snapshot
      JOIN LATERAL (${effectivePermission(sql`snapshot.skill_id`, subject, roles)}) access ON true
      LEFT JOIN ai.skill_user_disabled disabled
        ON disabled.skill_id = snapshot.skill_id AND disabled.user_id = ${userId}::uuid
      WHERE snapshot.turn_id = ${turnId}::uuid AND access.permission <> 'none'
        AND disabled.user_id IS NULL
      ORDER BY snapshot.skill_name
    `;
  return rows.flatMap((row) =>
    snapshotFiles(row.files).map((file) => ({
      path: file.path,
      mediaType: "text/markdown",
      size: new TextEncoder().encode(file.content).byteLength,
      updatedAt: iso(row.loaded_at),
    })),
  );
};

export const aiSkills = {
  /**
   * Skills a chat loaded, from the revision snapshots its turns pinned, most recently loaded first. The caller resolves
   * the chat for its owner first; this is the chat's own history and does not recheck current Skill access.
   */
  async listConversationUses(conversationId: string, limit = 50): Promise<AiConversationSkillUse[]> {
    const rows = await sql<{ name: string; description: string; turns: number | string; last_loaded_at: Date | string }[]>`
      SELECT snapshot.skill_name AS name,
             (array_agg(snapshot.description ORDER BY snapshot.loaded_at DESC))[1] AS description,
             count(*) AS turns, max(snapshot.loaded_at) AS last_loaded_at
      FROM ai.turn_skill_snapshots snapshot
      JOIN ai.turns turn ON turn.id = snapshot.turn_id
      WHERE turn.conversation_id = ${conversationId}::uuid
      GROUP BY snapshot.skill_name
      ORDER BY max(snapshot.loaded_at) DESC, snapshot.skill_name ASC
      LIMIT ${Math.min(Math.max(Math.floor(limit), 1), 100)}
    `;
    return rows.map((row) => ({
      name: row.name,
      description: row.description,
      turns: Number(row.turns),
      lastLoadedAt: (row.last_loaded_at instanceof Date ? row.last_loaded_at : new Date(row.last_loaded_at)).toISOString(),
    }));
  },

  async create(
    input: {
      subject: AiResourceContext;
      name: string;
      description: string;
      instructions: string;
      extraFrontmatter?: AiSkillExtraFrontmatter;
      references?: readonly AiSkillReferenceInput[];
    },
    authority: RequestAuthority | null = null,
  ): Promise<AiSkill> {
    requireAiResourceCreation(input.subject);
    const fields = validatedFields(input);
    const roles = await subjectRoles(input.subject, authority);
    return sql.begin(async (tx) => {
      const rows = await withAiShortIdForDb(
        tx,
        "idx_ai_skills_short_id",
        (attempt, shortId) => attempt<SkillRow[]>`
        INSERT INTO ai.skills (short_id, name, description, instructions, extra_frontmatter)
        VALUES (
          ${shortId}, ${fields.name}, ${fields.description}, ${fields.instructions},
          (${JSON.stringify(fields.extraFrontmatter)}::text)::jsonb
        )
        RETURNING *
      `,
      );
      for (const reference of fields.references) {
        await tx`
          INSERT INTO ai.skill_references (skill_id, path, content)
          VALUES (${rows[0]!.id}::uuid, ${reference.path}, ${reference.content})
        `;
      }
      await createSkillAccess(
        rows[0]!.id,
        { principal: principalForSubject(input.subject), permission: "admin" },
        input.subject.accessSubject,
        tx,
      );
      return (await toSkill(rows[0]!, input.subject, tx, roles))!;
    });
  },

  async list(subject: AiResourceContext | null, options: SkillListOptions = {}): Promise<AiSkillSummary[]> {
    return listSkillSummaries(subject, options);
  },

  async projectSkills(
    projectId: string,
    subject: AiResourceContext | null,
    options: { query?: string; page?: number; available?: boolean; authority?: RequestAuthority | null } = {},
  ) {
    const minimum = options.available ? "admin" : "read";
    const access = await authorizeProject(projectId, subject, minimum);
    if (!access) return null;
    const page = Math.max(1, Math.min(100000, Math.trunc(options.page ?? 1)));
    const skills = await listSkillSummaries(subject, {
      query: options.query,
      authority: options.authority,
      limit: 31,
      offset: (page - 1) * 30,
      project: { id: projectIdFor(access.proof, minimum), linked: !options.available },
      manageOnly: options.available,
    });
    return { items: skills.slice(0, 30), hasNext: skills.length > 30, page };
  },

  async linkProject(
    skillId: string,
    projectId: string,
    linked: boolean,
    subject: AiResourceContext | null,
    authority: RequestAuthority | null = null,
  ): Promise<boolean> {
    if (!(await authorizeProject(projectId, subject, "admin"))) return false;
    const roles = await subjectRoles(subject, authority);
    return sql.begin(async (tx) => {
      const access = await lockProject(tx, projectId, subject, "admin");
      if (!access) return false;
      const target = projectIdFor(access.proof, "admin");
      const [row] = await tx`SELECT id FROM ai.skills WHERE id=${skillId}::uuid FOR UPDATE`;
      const skill = row && (await authorizeSkill(skillId, subject, "admin", tx, roles));
      if (!row || !skill) return false;
      if (linked)
        await tx`INSERT INTO ai.project_skills(project_id,skill_id) VALUES(${target}::uuid,${skill.id}::uuid) ON CONFLICT DO NOTHING`;
      else await tx`DELETE FROM ai.project_skills WHERE project_id=${target}::uuid AND skill_id=${skill.id}::uuid`;
      return true;
    });
  },

  async linkedProjects(skillId: string, subject: AiResourceContext | null, authority: RequestAuthority | null = null) {
    const skill = await authorizeSkill(skillId, subject, "admin", sql, await subjectRoles(subject, authority));
    return skill ? linkedSkillProjects(skill.id, subject) : null;
  },

  async search(
    subject: AiResourceContext | null,
    query: string,
    limit = 30,
    options: { modelInvocableOnly?: boolean; authority?: RequestAuthority | null } = {},
  ): Promise<{ skills: AiSkillSummary[]; more: boolean }> {
    const size = Math.max(1, Math.min(200, limit));
    const skills = await aiSkills.list(subject, { ...options, query, enabledOnly: true, limit: size + 1 });
    return { skills: skills.slice(0, size), more: skills.length > size };
  },

  async get(
    skillId: string,
    subject: AiResourceContext | null,
    required: AiSkillPermission = "read",
    authority: RequestAuthority | null = null,
  ): Promise<AiSkill | null> {
    return requireSkill(await getRow(skillId), subject, required, sql, await subjectRoles(subject, authority));
  },

  async getByShortId(
    shortId: string,
    subject: AiResourceContext | null,
    required: AiSkillPermission = "read",
    authority: RequestAuthority | null = null,
  ): Promise<AiSkill | null> {
    return requireSkill(await getRowByShortId(shortId), subject, required, sql, await subjectRoles(subject, authority));
  },

  async getByName(
    name: string,
    subject: AiResourceContext | null,
    required: AiSkillPermission = "read",
    authority: RequestAuthority | null = null,
  ): Promise<AiSkill | null> {
    return requireSkill(await getRowByName(name), subject, required, sql, await subjectRoles(subject, authority));
  },

  async update(
    skillId: string,
    subject: AiResourceContext | null,
    input: {
      expectedRevision: number;
      name: string;
      description: string;
      instructions: string;
      extraFrontmatter?: AiSkillExtraFrontmatter;
      references?: readonly AiSkillReferenceInput[];
    },
    authority: RequestAuthority | null = null,
  ): Promise<AiSkill | null> {
    const fields = validatedFields(input);
    const roles = await subjectRoles(subject, authority);
    return sql.begin(async (tx) => {
      const [row] = await tx<SkillRow[]>`SELECT * FROM ai.skills WHERE id = ${skillId}::uuid FOR UPDATE`;
      const skill = row && (await authorizeSkill(row.id, subject, "write", tx, roles));
      if (!row || !skill) return null;
      if (Number(row.revision) !== input.expectedRevision) throw new AiSkillRevisionConflictError();
      const [updated] = await tx<SkillRow[]>`
        UPDATE ai.skills
        SET name = ${fields.name}, description = ${fields.description}, instructions = ${fields.instructions},
            extra_frontmatter = (${JSON.stringify(fields.extraFrontmatter)}::text)::jsonb,
            revision = revision + 1, updated_at = now()
        WHERE id = ${skill.id}::uuid
        RETURNING *
      `;
      await tx`DELETE FROM ai.skill_references WHERE skill_id = ${skill.id}::uuid`;
      for (const reference of fields.references) {
        await tx`
          INSERT INTO ai.skill_references (skill_id, path, content)
          VALUES (${skill.id}::uuid, ${reference.path}, ${reference.content})
        `;
      }
      return toSkill(updated!, subject, tx, roles);
    });
  },

  async delete(skillId: string, subject: AiResourceContext | null, authority: RequestAuthority | null = null): Promise<boolean> {
    const roles = await subjectRoles(subject, authority);
    return sql.begin(async (tx) => {
      const [row] = await tx<SkillRow[]>`SELECT * FROM ai.skills WHERE id = ${skillId}::uuid FOR UPDATE`;
      const skill = row && (await authorizeSkill(row.id, subject, "admin", tx, roles));
      if (!row || !skill) return false;
      const accessIds = (await tx<{ access_id: string }[]>`SELECT access_id FROM ai.skill_access WHERE skill_id = ${skill.id}::uuid`).map(
        (entry) => entry.access_id,
      );
      await tx`DELETE FROM ai.skills WHERE id = ${skill.id}::uuid`;
      if (accessIds.length) await tx`DELETE FROM auth.access WHERE id = ANY(${toPgUuidArray(accessIds)}::uuid[])`;
      return true;
    });
  },

  async listAccess(
    skillId: string,
    subject: AiResourceContext | null,
    authority: RequestAuthority | null = null,
    locale?: string,
  ): Promise<AiSkillAccess[] | null> {
    const roles = await subjectRoles(subject, authority);
    const entries = await sql.begin(async (tx) => {
      const [row] = await tx<SkillRow[]>`SELECT * FROM ai.skills WHERE id=${skillId}::uuid FOR UPDATE`;
      const skill = row && (await authorizeSkill(row.id, subject, "admin", tx, roles));
      if (!row || !skill) return null;
      return listSkillAccess(skill.id, tx);
    });
    return entries === null ? null : resolveDisplayNames(entries, { canManageTarget: true, locale });
  },

  /** For a preview: why `grantAccess()` would refuse this recipient with this level, or null. */
  async grantRefusal(skillId: string, subject: AiResourceContext, input: SkillGrant) {
    const checked = await checkNewAccess({ ...input, ...ownAccountAtSkill(skillId, subject.accessSubject) });
    return checked.ok ? null : checked;
  },

  async grantAccess(
    skillId: string,
    subject: AiResourceContext | null,
    input: { principal: Principal; permission: AiSkillPermission },
    expectedAccessRevision?: string,
    authority: RequestAuthority | null = null,
    locale?: string,
  ): Promise<AiSkillAccess | null> {
    const roles = await subjectRoles(subject, authority);
    const entry = await sql.begin(async (tx) => {
      if (!subject || !(await lockAccessMutationAuthority({ subject: subject.accessSubject, principal: input.principal }, tx))) return null;
      const [row] = await tx<SkillRow[]>`SELECT * FROM ai.skills WHERE id = ${skillId}::uuid FOR UPDATE`;
      const skill = row && (await authorizeSkill(row.id, subject, "admin", tx, roles));
      if (!row || !skill) return null;
      await checkAccessRevision(skill.id, expectedAccessRevision, tx);
      return createSkillAccess(skill.id, input, subject.accessSubject, tx);
    });
    return entry ? (await resolveDisplayNames([entry], { canManageTarget: true, locale }))[0]! : null;
  },

  async updateAccess(
    skillId: string,
    accessId: string,
    subject: AiResourceContext | null,
    permission: AiSkillPermission,
    expectedAccessRevision?: string,
    authority: RequestAuthority | null = null,
  ): Promise<boolean> {
    const roles = await subjectRoles(subject, authority);
    return sql.begin(async (tx) => {
      if (
        !subject ||
        !(await lockAccessMutationAuthority(
          {
            subject: subject.accessSubject,
            accessId: sql`(SELECT access_id FROM ai.skill_access WHERE skill_id = ${skillId}::uuid AND short_id = ${accessId})`,
          },
          tx,
        ))
      )
        return false;
      const [row] = await tx<SkillRow[]>`SELECT * FROM ai.skills WHERE id = ${skillId}::uuid FOR UPDATE`;
      const skill = row && (await authorizeSkill(row.id, subject, "admin", tx, roles));
      if (!row || !skill) return false;
      await checkAccessRevision(skill.id, expectedAccessRevision, tx);
      return updateSkillAccess(skill.id, accessId, permission, tx);
    });
  },

  async revokeAccess(
    skillId: string,
    accessId: string,
    subject: AiResourceContext | null,
    expectedAccessRevision?: string,
    authority: RequestAuthority | null = null,
  ): Promise<boolean> {
    const roles = await subjectRoles(subject, authority);
    return sql.begin(async (tx) => {
      if (
        !subject ||
        !(await lockAccessMutationAuthority(
          {
            subject: subject.accessSubject,
            accessId: sql`(SELECT access_id FROM ai.skill_access WHERE skill_id = ${skillId}::uuid AND short_id = ${accessId})`,
          },
          tx,
        ))
      )
        return false;
      const [row] = await tx<SkillRow[]>`SELECT * FROM ai.skills WHERE id = ${skillId}::uuid FOR UPDATE`;
      const skill = row && (await authorizeSkill(row.id, subject, "admin", tx, roles));
      if (!row || !skill) return false;
      await checkAccessRevision(skill.id, expectedAccessRevision, tx);
      return revokeSkillAccess(skill.id, accessId, tx);
    });
  },

  admin: {
    linkedProjects: linkedSkillProjects,
    // Platform-owned recovery API: callers must enforce platform-admin authorization.
    async list(params: {
      search?: string;
      page?: number;
      perPage?: number;
    }): Promise<{ items: AiSkillAdminListItem[]; total: number; page: number; perPage: number }> {
      const perPage = Math.min(Math.max(params.perPage ?? 100, 1), 500);
      const page = Math.max(params.page ?? 1, 1);
      const offset = (page - 1) * perPage;
      const pattern = skillSearchPattern(params.search);
      const [countRow] = await sql<{ total: number }[]>`
        SELECT count(*)::int AS total
        FROM ai.skills skill
        WHERE ${pattern}::text IS NULL
          OR lower(skill.name) LIKE ${pattern} ESCAPE '\\'
          OR lower(skill.description) LIKE ${pattern} ESCAPE '\\'
          OR lower(skill.short_id) LIKE ${pattern} ESCAPE '\\'
      `;
      const rows = await sql<AdminSkillRow[]>`
        SELECT skill.*, app_skill.app_id, app_skill.app_name, app_skill.source_hash, app_skill.applied_hash, app_skill.available,
               (SELECT COALESCE(jsonb_agg(jsonb_build_object('path', content.path, 'content', content.content)), '[]'::jsonb)
                FROM ai.skill_references content WHERE content.skill_id = skill.id) AS content_references,
               count(DISTINCT reference.path)::int AS reference_count,
               count(DISTINCT skill_access.access_id)::int AS access_count,
               count(DISTINCT skill_access.access_id) FILTER (WHERE access.permission = 'admin')::int AS admin_count
        FROM ai.skills skill
        LEFT JOIN ai.app_skills app_skill ON app_skill.skill_id=skill.id
        LEFT JOIN ai.skill_references reference ON reference.skill_id = skill.id
        LEFT JOIN ai.skill_access skill_access ON skill_access.skill_id = skill.id
        LEFT JOIN auth.access access ON access.id = skill_access.access_id
        WHERE ${pattern}::text IS NULL
          OR lower(skill.name) LIKE ${pattern} ESCAPE '\\'
          OR lower(skill.description) LIKE ${pattern} ESCAPE '\\'
          OR lower(skill.short_id) LIKE ${pattern} ESCAPE '\\'
        GROUP BY skill.id, app_skill.key
        ORDER BY skill.updated_at DESC, skill.id
        LIMIT ${perPage} OFFSET ${offset}
      `;
      return { items: rows.map(toAdminSkill), total: countRow?.total ?? 0, page, perPage };
    },

    async summary(params: { search?: string } = {}): Promise<AiSkillAdminSummary> {
      const pattern = skillSearchPattern(params.search);
      const [row] = await sql<{ total: number; unmanaged: number; total_access: number }[]>`
        WITH filtered AS (
          SELECT skill.id,
                 count(DISTINCT skill_access.access_id)::int AS access_count,
                 count(DISTINCT skill_access.access_id) FILTER (WHERE access.permission = 'admin')::int AS admin_count
          FROM ai.skills skill
          LEFT JOIN ai.skill_access skill_access ON skill_access.skill_id = skill.id
          LEFT JOIN auth.access access ON access.id = skill_access.access_id
          WHERE ${pattern}::text IS NULL
            OR lower(skill.name) LIKE ${pattern} ESCAPE '\\'
            OR lower(skill.description) LIKE ${pattern} ESCAPE '\\'
            OR lower(skill.short_id) LIKE ${pattern} ESCAPE '\\'
          GROUP BY skill.id
        )
        SELECT count(*)::int AS total,
               count(*) FILTER (WHERE admin_count = 0 AND NOT EXISTS (SELECT 1 FROM ai.app_skills WHERE skill_id=filtered.id))::int AS unmanaged,
               coalesce(sum(access_count), 0)::int AS total_access
        FROM filtered
      `;
      return { total: row?.total ?? 0, unmanaged: row?.unmanaged ?? 0, totalAccess: row?.total_access ?? 0 };
    },

    async getByShortId(shortId: string): Promise<AiSkillAdminListItem | null> {
      const rows = await sql<AdminSkillRow[]>`
        SELECT skill.*, app_skill.app_id, app_skill.app_name, app_skill.source_hash, app_skill.applied_hash, app_skill.available,
               (SELECT COALESCE(jsonb_agg(jsonb_build_object('path', content.path, 'content', content.content)), '[]'::jsonb)
                FROM ai.skill_references content WHERE content.skill_id = skill.id) AS content_references,
               count(DISTINCT reference.path)::int AS reference_count,
               count(DISTINCT skill_access.access_id)::int AS access_count,
               count(DISTINCT skill_access.access_id) FILTER (WHERE access.permission = 'admin')::int AS admin_count
        FROM ai.skills skill
        LEFT JOIN ai.app_skills app_skill ON app_skill.skill_id=skill.id
        LEFT JOIN ai.skill_references reference ON reference.skill_id = skill.id
        LEFT JOIN ai.skill_access skill_access ON skill_access.skill_id = skill.id
        LEFT JOIN auth.access access ON access.id = skill_access.access_id
        WHERE skill.short_id = ${shortId}
        GROUP BY skill.id, app_skill.key
      `;
      return rows[0] ? toAdminSkill(rows[0]) : null;
    },

    listAccess: async (skillId: string, locale?: string) =>
      resolveDisplayNames(await listSkillAccess(skillId), { canManageTarget: true, cloudAdmin: true, locale }),

    async grantAccess(
      skillId: string,
      input: { principal: Principal; permission: AiSkillPermission },
      locale?: string,
      requestedBy: AccessSubject | null = null,
    ): Promise<AiSkillAccess | null> {
      const entry = await sql.begin(async (tx) => {
        const [row] = await tx<SkillRow[]>`SELECT * FROM ai.skills WHERE id = ${skillId}::uuid FOR UPDATE`;
        if (!row) return null;
        return createSkillAccess(skillId, input, requestedBy, tx);
      });
      return entry ? (await resolveDisplayNames([entry], { canManageTarget: true, cloudAdmin: true, locale }))[0]! : null;
    },

    async updateAccess(skillId: string, accessId: string, permission: AiSkillPermission): Promise<boolean> {
      return sql.begin(async (tx) => {
        const [row] = await tx<SkillRow[]>`SELECT * FROM ai.skills WHERE id = ${skillId}::uuid FOR UPDATE`;
        if (!row) return false;
        return updateSkillAccess(skillId, accessId, permission, tx);
      });
    },

    async revokeAccess(skillId: string, accessId: string): Promise<boolean> {
      return sql.begin(async (tx) => {
        const [row] = await tx<SkillRow[]>`SELECT * FROM ai.skills WHERE id = ${skillId}::uuid FOR UPDATE`;
        if (!row) return false;
        return revokeSkillAccess(skillId, accessId, tx);
      });
    },

    async delete(skillId: string): Promise<boolean> {
      return sql.begin(async (tx) => {
        const [row] = await tx<SkillRow[]>`SELECT * FROM ai.skills WHERE id = ${skillId}::uuid FOR UPDATE`;
        if (!row) return false;
        const accessIds = (await tx<{ access_id: string }[]>`SELECT access_id FROM ai.skill_access WHERE skill_id = ${skillId}::uuid`).map(
          (entry) => entry.access_id,
        );
        await tx`DELETE FROM ai.skills WHERE id = ${skillId}::uuid`;
        if (accessIds.length) await tx`DELETE FROM auth.access WHERE id = ANY(${toPgUuidArray(accessIds)}::uuid[])`;
        return true;
      });
    },
  },

  async setEnabled(
    skillId: string,
    subject: AiResourceContext | null,
    enabled: boolean,
    authority: RequestAuthority | null = null,
  ): Promise<boolean | null> {
    if (!aiResourceUserId(subject)) return null;
    const roles = await subjectRoles(subject, authority);
    return sql.begin(async (tx) => {
      const skill = await authorizeSkill(skillId, subject, "read", tx, roles);
      if (!skill) return null;
      if (enabled) {
        await tx`
          DELETE FROM ai.skill_user_disabled
          WHERE skill_id = ${skill.id}::uuid AND user_id = ${aiResourceUserId(subject)}::uuid
        `;
      } else {
        await tx`
          INSERT INTO ai.skill_user_disabled (skill_id, user_id)
          VALUES (${skill.id}::uuid, ${aiResourceUserId(subject)}::uuid)
          ON CONFLICT (skill_id, user_id) DO NOTHING
        `;
      }
      return enabled;
    });
  },

  async setReference(
    skillId: string,
    subject: AiResourceContext | null,
    input: { expectedRevision: number; path: string; content: string },
    authority: RequestAuthority | null = null,
  ): Promise<AiSkill | null> {
    return this.setReferences(
      skillId,
      subject,
      {
        expectedRevision: input.expectedRevision,
        references: [{ path: input.path, content: input.content }],
      },
      authority,
    );
  },

  async setReferences(
    skillId: string,
    subject: AiResourceContext | null,
    input: { expectedRevision: number; references: readonly AiSkillReferenceInput[] },
    authority: RequestAuthority | null = null,
  ): Promise<AiSkill | null> {
    if (input.references.length === 0) throw new AiSkillInputError("Set at least one Skill reference.");
    const references = validateAiSkillReferences(input.references);
    const roles = await subjectRoles(subject, authority);
    return sql.begin(async (tx) => {
      const [row] = await tx<SkillRow[]>`SELECT * FROM ai.skills WHERE id = ${skillId}::uuid FOR UPDATE`;
      const skill = row && (await authorizeSkill(row.id, subject, "write", tx, roles));
      if (!row || !skill) return null;
      if (Number(row.revision) !== input.expectedRevision) throw new AiSkillRevisionConflictError();
      const existing = await tx<AiSkillReferenceInput[]>`
        SELECT path, content FROM ai.skill_references WHERE skill_id = ${skill.id}::uuid
      `;
      const merged = new Map(existing.map((reference) => [reference.path, reference]));
      for (const reference of references) merged.set(reference.path, reference);
      validateAiSkillReferences([...merged.values()]);
      for (const reference of references) {
        await tx`
          INSERT INTO ai.skill_references (skill_id, path, content)
          VALUES (${skill.id}::uuid, ${reference.path}, ${reference.content})
          ON CONFLICT (skill_id, path) DO UPDATE SET content = EXCLUDED.content
        `;
      }
      const [updated] = await tx<SkillRow[]>`
        UPDATE ai.skills SET revision = revision + 1, updated_at = now()
        WHERE id = ${skill.id}::uuid RETURNING *
      `;
      return toSkill(updated!, subject, tx, roles);
    });
  },

  async removeReference(
    skillId: string,
    subject: AiResourceContext | null,
    input: { expectedRevision: number; path: string },
    authority: RequestAuthority | null = null,
  ): Promise<AiSkill | null> {
    const [reference] = validateAiSkillReferences([{ path: input.path, content: "" }]);
    const roles = await subjectRoles(subject, authority);
    return sql.begin(async (tx) => {
      const [row] = await tx<SkillRow[]>`SELECT * FROM ai.skills WHERE id = ${skillId}::uuid FOR UPDATE`;
      const skill = row && (await authorizeSkill(row.id, subject, "write", tx, roles));
      if (!row || !skill) return null;
      if (Number(row.revision) !== input.expectedRevision) throw new AiSkillRevisionConflictError();
      const deleted = await tx`
        DELETE FROM ai.skill_references
        WHERE skill_id = ${skill.id}::uuid AND path = ${reference!.path}
      `;
      if (deleted.count === 0) return null;
      const [updated] = await tx<SkillRow[]>`
        UPDATE ai.skills SET revision = revision + 1, updated_at = now()
        WHERE id = ${skill.id}::uuid RETURNING *
      `;
      return toSkill(updated!, subject, tx, roles);
    });
  },

  /** `null` means that the person may not use the Skill now. Throws when that could not be found out. */
  async loadForTurn(
    turnId: string,
    selector: string | { id: string },
    subject: AiResourceContext | null,
    authority: RequestAuthority | null = null,
  ): Promise<AiLoadedSkillSnapshot | null> {
    const name = typeof selector === "string" ? validateAiSkillName(selector) : null;
    const shortId = typeof selector === "string" ? null : selector.id;
    if (shortId !== null && !AI_SHORT_ID_PATTERN.test(shortId)) throw new AiSkillInputError("Invalid Skill ID.");
    const roles = await subjectRoles(subject, authority);
    return sql.begin(async (tx) => {
      const [row] = await tx<SkillRow[]>`
        SELECT * FROM ai.skills WHERE name = ${name} OR short_id = ${shortId} FOR SHARE
      `;
      if (roles.guest && row?.name === "code-authoring") return null;
      let skill = await requireSkill(row ?? null, subject, "read", tx, roles);
      if (row && !skill) {
        if (await skillAccessUnknown(row.id, roles, tx)) throw new AiSkillAccessUnknownError();
        // The app can have come back after the first decision: only a no that is given while it is there counts.
        skill = await requireSkill(row, subject, "read", tx, roles);
      }
      if (!skill?.enabled) return null;
      if (name !== null && skill.manualOnly)
        throw new AiSkillInputError(
          `Skill "${skill.name}" starts only when the user selects it. If the user selected it, load it by the ID of its attached core.ai.skill resource.`,
        );
      const files = skillSnapshotFiles(skill);
      await tx`
        INSERT INTO ai.turn_skill_snapshots (turn_id, skill_id, skill_name, description, revision, instructions, files)
        VALUES (
          ${turnId}::uuid, ${skill.id}::uuid, ${skill.name}, ${skill.description}, ${skill.revision}, ${skill.instructions},
          (${JSON.stringify(files)}::text)::jsonb
        )
        ON CONFLICT DO NOTHING
      `;
      const [snapshot] = await tx<SnapshotRow[]>`
        SELECT skill_name, description, revision, instructions, files, loaded_at
        FROM ai.turn_skill_snapshots
        WHERE turn_id = ${turnId}::uuid AND skill_id = ${skill.id}::uuid
      `;
      if (!snapshot) return null;
      const pinnedFiles = snapshotFiles(snapshot.files);
      const skillFile = pinnedFiles.find((file) => file.path === `${snapshot.skill_name}/SKILL.md`);
      return {
        name: snapshot.skill_name,
        description: snapshot.description,
        revision: Number(snapshot.revision),
        instructions: mountAiSkillInstructionLinks(snapshot.skill_name, snapshot.instructions),
        files: pinnedFiles.map((file) => ({ ...file, path: mountAiSkillFilePath(file.path) })),
        loadTools: skillFile ? aiSkillLoadTools(splitAiSkillMarkdown(skillFile.content).fields) : [],
        loadedAt: iso(snapshot.loaded_at),
      };
    });
  },

  async listTurnFiles(
    turnId: string,
    subject: AiResourceContext | null,
    authority: RequestAuthority | null = null,
  ): Promise<AiSkillFileToolStat[]> {
    return listSkillTurnFiles(turnId, subject, await subjectRoles(subject, authority));
  },

  async readTurnFile(
    turnId: string,
    path: string,
    subject: AiResourceContext | null,
    authority: RequestAuthority | null = null,
  ): Promise<AiSkillFileToolContent | null> {
    const roles = await subjectRoles(subject, authority);
    const files = await listSkillTurnFiles(turnId, subject, roles);
    const stat = files.find((file) => file.path === path);
    if (!stat) return null;
    const [skillName] = path.split("/", 1);
    const userId = aiResourceUserId(subject);
    const [row] = await sql<SnapshotRow[]>`
      SELECT DISTINCT snapshot.skill_name, snapshot.description, snapshot.revision, snapshot.instructions,
             snapshot.files, snapshot.loaded_at
      FROM ai.turn_skill_snapshots snapshot
      JOIN LATERAL (${effectivePermission(sql`snapshot.skill_id`, subject, roles)}) access ON true
      LEFT JOIN ai.skill_user_disabled disabled
        ON disabled.skill_id = snapshot.skill_id AND disabled.user_id = ${userId}::uuid
      WHERE snapshot.turn_id = ${turnId}::uuid AND snapshot.skill_name = ${skillName}
        AND access.permission <> 'none' AND disabled.user_id IS NULL
      LIMIT 1
    `;
    const file = row ? snapshotFiles(row.files).find((entry) => entry.path === path) : null;
    return file ? { ...stat, bytes: new TextEncoder().encode(file.content) } : null;
  },
};
