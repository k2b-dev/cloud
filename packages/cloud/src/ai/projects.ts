import type { SQL, SQLQuery } from "bun";
import type { CloudResourceRef } from "../contracts/capabilities";
import { AuthenticatedPrincipalSchema, type ServiceAccountAccess, type ServiceAccountOwnerWord } from "../contracts/shared";
import { sql } from "../runtime/clients";
import {
  accessAtRest,
  buildAccessPrincipalCondition,
  createAccess,
  deleteAccess,
  ensureManagerRemains,
  lockAccessMutationAuthority,
  type PermissionLevel,
  type Principal,
  updateAccess,
} from "../server/services/access";
import { resolveDisplayNames } from "../server/services/access-display";
import { type Authorized, authorizedId, grantRule } from "../server/services/permission-context";
import { serviceAccountOwnerWordSql } from "../services/accounts/group-sql";
import { audit } from "../services/audit";
import { stripImageMetadata } from "../services/image-metadata";
import { toPgUuidArray } from "../services/postgres";
import { type AiModelRequest, AiModelRequestSchema } from "../shared/ai-models";
import { AiFileVersionConflict, AiFileWriteError, aiFileContentVersion } from "./file-content-version";
import { isAiImage } from "./file-media-type";
import { mountAiProjectFilePath } from "./file-mount";
import { pickStoredAiFilePath } from "./files-store";
import {
  AiAccessRefusedError,
  type AiResourceContext,
  accessChanged,
  aiPermissions,
  aiProjectPermissionCap,
  aiResourceAccessSubject,
  aiResourceEntry,
  capAiResourcePermission,
  requireAiResourceCreation,
} from "./projects-authorization";
import { withAiShortIdForDb } from "./short-id";
import type { AiProjectPromptSnapshot } from "./types";

export const AI_PROJECT_NAME_MAX_CHARS = 120;
export const AI_PROJECT_DESCRIPTION_MAX_CHARS = 500;
export const AI_PROJECT_INSTRUCTIONS_MAX_CHARS = 16_000;
export const AI_PROJECT_KNOWLEDGE_MAX_CHARS = 100_000;
export const AI_PROJECT_FILE_MAX_BYTES = 10 * 1024 * 1024;
const AI_PROJECT_PROMPT_MANIFEST_MAX_CHARS = 20_000;

export type AiProjectPermission = Exclude<PermissionLevel, "none">;

export class AiProjectLastAdminError extends Error {
  constructor() {
    super("A Project must keep at least one admin access entry.");
    this.name = "AiProjectLastAdminError";
  }
}

export type AiProject = {
  id: string;
  shortId: string;
  name: string;
  description: string;
  icon: string;
  instructions: string;
  defaultModel: AiModelRequest | null;
  permission: AiProjectPermission;
  revision: number;
  createdAt: string;
  updatedAt: string;
};

export type AiProjectKnowledge = {
  id: string;
  shortId: string;
  projectId: string;
  title: string;
  content: string;
  createdAt: string;
  updatedAt: string;
};

export type AiProjectFile = {
  id: string;
  shortId: string;
  projectId: string;
  path: string;
  mediaType: string;
  size: number;
  updatedAt: string;
};

export type AiProjectReference = {
  id: string;
  shortId: string;
  projectId: string;
  ref: CloudResourceRef;
  label: string;
  createdAt: string;
};

export type AiProjectAccess = {
  id: string;
  shortId: string;
  principal: Principal;
  permission: AiProjectPermission;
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

export type AiProjectAdminListItem = {
  id: string;
  shortId: string;
  name: string;
  description: string;
  icon: string;
  accessCount: number;
  adminCount: number;
  createdAt: string;
  updatedAt: string;
};

export type AiProjectAdminSummary = {
  total: number;
  unmanaged: number;
  totalAccess: number;
};

type ProjectRow = {
  id: string;
  short_id: string;
  name: string;
  description: string;
  icon: string;
  instructions: string;
  default_model: AiModelRequest | null;
  revision: number;
  created_at: Date | string;
  updated_at: Date | string;
};

type KnowledgeRow = {
  id: string;
  short_id: string;
  project_id: string;
  title: string;
  content: string;
  created_at: Date | string;
  updated_at: Date | string;
};

type FileRow = {
  id: string;
  short_id: string;
  project_id: string;
  path: string;
  media_type: string;
  size: number;
  updated_at: Date | string;
};

type ReferenceRow = {
  id: string;
  short_id: string;
  project_id: string;
  resource_type: string;
  resource_id: string;
  label: string;
  created_at: Date | string;
};

type ProjectAccessRow = {
  short_id: string;
  user_id: string | null;
  group_id: string | null;
  service_account_id: string | null;
  authenticated_only: boolean;
  permission: AiProjectPermission;
  created_at: Date | string;
  display_name: string | null;
  avatar_hash: string | null;
  service_account_access: ServiceAccountAccess | null;
  service_account_owner_word: ServiceAccountOwnerWord | null;
  at_rest: boolean;
};

type AdminProjectRow = ProjectRow & {
  access_count: number;
  admin_count: number;
};

const iso = (value: Date | string): string => (value instanceof Date ? value.toISOString() : new Date(value).toISOString());
const actorUserId = (input: AiResourceContext | null): string | null => {
  const subject = aiResourceAccessSubject(input);
  return subject?.type === "user" ? subject.userId : null;
};

const principalForSubject = (input: AiResourceContext): Principal => {
  const subject = aiResourceAccessSubject(input)!;
  return subject.type === "user"
    ? { type: "user", userId: subject.userId }
    : { type: "service_account", serviceAccountId: subject.serviceAccountId };
};

export const projectAccessMatch = (input: AiResourceContext | null): SQLQuery => {
  const subject = aiResourceAccessSubject(input);
  return subject === null || aiProjectPermissionCap(input) === "none"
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
          // A project has no public entry, see `AuthenticatedPrincipalSchema`.
          permission: null,
        },
      });
};

const projectRule = grantRule({
  name: "ai.project",
  pre: (authority) => (aiProjectPermissionCap(authority) === "none" ? { deny: true } : undefined),
  accessIds: (id) => sql`SELECT access_id FROM ai.project_access WHERE project_id=${id}::uuid`,
});

type ProjectProof<L extends AiProjectPermission> = Authorized<typeof projectRule, L>;
export const projectIdFor = <L extends AiProjectPermission>(proof: ProjectProof<L>, minimum: L) =>
  authorizedId(proof, projectRule, minimum);

export const authorizeProject = async <L extends AiProjectPermission>(
  id: string,
  subject: AiResourceContext | null,
  minimum: L,
  db?: SQL,
) => {
  if (!subject || aiProjectPermissionCap(subject) === "none") return null;
  const ctx = aiPermissions(subject, db);
  const result = await ctx.require(projectRule, id, minimum);
  return result.ok ? { proof: result.data, ctx } : null;
};

const toProject = (row: ProjectRow, permission: PermissionLevel): AiProject | null => {
  if (permission === "none") return null;
  return {
    id: row.id,
    shortId: row.short_id,
    name: row.name,
    description: row.description,
    icon: row.icon,
    instructions: row.instructions,
    defaultModel: row.default_model ? AiModelRequestSchema.parse(row.default_model) : null,
    permission,
    revision: Number(row.revision),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
};

const toKnowledge = (row: KnowledgeRow): AiProjectKnowledge => ({
  id: row.id,
  shortId: row.short_id,
  projectId: row.project_id,
  title: row.title,
  content: row.content,
  createdAt: iso(row.created_at),
  updatedAt: iso(row.updated_at),
});

const toFile = (row: FileRow): AiProjectFile => ({
  id: row.id,
  shortId: row.short_id,
  projectId: row.project_id,
  path: row.path,
  mediaType: row.media_type,
  size: Number(row.size),
  updatedAt: iso(row.updated_at),
});

const toReference = (row: ReferenceRow): AiProjectReference => ({
  id: row.id,
  shortId: row.short_id,
  projectId: row.project_id,
  ref: { type: row.resource_type, id: row.resource_id },
  label: row.label,
  createdAt: iso(row.created_at),
});

const toProjectAccess = (row: ProjectAccessRow): AiProjectAccess => ({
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
});

const toAdminProject = (row: AdminProjectRow): AiProjectAdminListItem => ({
  id: row.id,
  shortId: row.short_id,
  name: row.name,
  description: row.description,
  icon: row.icon,
  accessCount: Number(row.access_count),
  adminCount: Number(row.admin_count),
  createdAt: iso(row.created_at),
  updatedAt: iso(row.updated_at),
});

const getRow = async (projectId: string, db: SQL = sql): Promise<ProjectRow | null> => {
  const rows = await db<ProjectRow[]>`SELECT * FROM ai.projects WHERE id = ${projectId}::uuid`;
  return rows[0] ?? null;
};

const getRowByShortId = async (shortId: string): Promise<ProjectRow | null> => {
  const rows = await sql<ProjectRow[]>`SELECT * FROM ai.projects WHERE short_id = ${shortId}`;
  return rows[0] ?? null;
};

// Keep presentation outside transactions: it may need another connection and registry metadata.
const listProjectAccess = async (projectId: string, db: SQL = sql): Promise<AiProjectAccess[]> => {
  const rows = await db<ProjectAccessRow[]>`
    SELECT project_access.short_id, a.user_id, a.group_id, a.service_account_id, a.authenticated_only,
           a.permission, a.created_at, ${accessAtRest()} AS at_rest,
           COALESCE(NULLIF(users.display_name, ''), users.uid, groups.name) AS display_name,
           users.avatar_hash, service_accounts.account_access AS service_account_access,
           ${serviceAccountOwnerWordSql(sql`service_accounts`)} AS service_account_owner_word
    FROM ai.project_access project_access
    JOIN auth.access a ON a.id = project_access.access_id
    LEFT JOIN auth.users users ON users.id = a.user_id
    LEFT JOIN auth.groups groups ON groups.id = a.group_id
    LEFT JOIN auth.service_accounts service_accounts ON service_accounts.id = a.service_account_id
    WHERE project_access.project_id = ${projectId}::uuid
    ORDER BY a.created_at, a.id
  `;
  return rows.map(toProjectAccess);
};

const createProjectAccess = async (
  projectId: string,
  input: { principal: Principal; permission: AiProjectPermission },
  db: SQL,
): Promise<AiProjectAccess> => {
  AuthenticatedPrincipalSchema.parse(input.principal);
  const created = await createAccess(input, db);
  if (!created.ok) throw new AiAccessRefusedError(created.error);
  let shortId = "";
  await withAiShortIdForDb(db, "idx_ai_project_access_short_id", (attempt, candidate) => {
    shortId = candidate;
    return attempt`
      INSERT INTO ai.project_access (project_id, access_id, short_id)
      VALUES (${projectId}::uuid, ${created.data.id}::uuid, ${candidate})
    `;
  });
  const entry = (await listProjectAccess(projectId, db)).find((item) => item.shortId === shortId);
  if (!entry) throw new Error("Failed to read the created Project access entry.");
  return entry;
};

const updateProjectAccess = async (projectId: string, accessId: string, permission: AiProjectPermission, db: SQL): Promise<boolean> => {
  const [bound] = await db<{ id: string }[]>`
    SELECT access.id
    FROM ai.project_access project_access
    JOIN auth.access access ON access.id = project_access.access_id
    WHERE project_access.project_id = ${projectId}::uuid AND project_access.short_id = ${accessId}
  `;
  if (!bound) return false;
  const before = await listProjectAccess(projectId, db);
  const guarded = ensureManagerRemains({
    before,
    after: before.map((entry) => (entry.shortId === accessId ? { ...entry, permission } : entry)),
  });
  if (!guarded.ok) throw new AiProjectLastAdminError();
  return accessChanged(await updateAccess({ id: bound.id, permission }, db));
};

const revokeProjectAccess = async (projectId: string, accessId: string, db: SQL): Promise<boolean> => {
  const [bound] = await db<{ access_id: string }[]>`
    SELECT project_access.access_id
    FROM ai.project_access project_access
    JOIN auth.access access ON access.id = project_access.access_id
    WHERE project_access.project_id = ${projectId}::uuid AND project_access.short_id = ${accessId}
  `;
  if (!bound) return false;
  const before = await listProjectAccess(projectId, db);
  const guarded = ensureManagerRemains({ before, after: before.filter((entry) => entry.shortId !== accessId) });
  if (!guarded.ok) throw new AiProjectLastAdminError();
  const deleted = await deleteAccess({ id: bound.access_id }, db);
  if (!deleted.ok) throw new Error(deleted.error.message);
  return true;
};

const readProject = async (target: ProjectProof<"read">, db: SQL) => getRow(projectIdFor(target, "read"), db);

const loadProject = async (id: string, subject: AiResourceContext | null, minimum: AiProjectPermission = "read", db: SQL = sql) => {
  const access = await authorizeProject(id, subject, minimum, db === sql ? undefined : db);
  if (!access) return null;
  const row = await readProject(access.proof, db);
  return row ? toProject(row, await access.ctx.level(projectRule, row.id)) : null;
};

const loadProjectByShortId = async (shortId: string, subject: AiResourceContext | null, minimum: AiProjectPermission = "read") => {
  const row = await getRowByShortId(shortId);
  if (!row) return null;
  const access = await authorizeProject(row.id, subject, minimum);
  return access ? toProject(row, await access.ctx.level(projectRule, projectIdFor(access.proof, minimum))) : null;
};

/** Recheck after the lock, including when a request already read the same project. */
export const lockProject = async <L extends AiProjectPermission>(tx: SQL, id: string, subject: AiResourceContext | null, minimum: L) => {
  const [row] = await tx<{ id: string }[]>`SELECT id FROM ai.projects WHERE id=${id}::uuid FOR UPDATE`;
  if (!row) return null;
  return authorizeProject(row.id, subject, minimum, tx);
};

const touchProject = async (db: SQL, projectId: string): Promise<void> => {
  await db`UPDATE ai.projects SET revision = revision + 1, updated_at = now() WHERE id = ${projectId}::uuid`;
};

/** Relative, no `.`/`..` segments, Unicode NFC so equivalent spellings address one file. */
const normalizeProjectPath = (value: string): string => {
  const path = value.trim().replace(/\\/g, "/").replace(/^\/+/, "").normalize("NFC");
  if (!path || path.length > 500 || path.split("/").some((part) => !part || part === "." || part === "..")) {
    throw new Error("Invalid project file path.");
  }
  return path;
};

const projectSearchPattern = (value: string | undefined): string | null => {
  const query = value?.trim().toLowerCase();
  return query ? `%${query.replace(/[\\%_]/g, (character) => `\\${character}`)}%` : null;
};

export const aiProjects = {
  async create(input: {
    subject: AiResourceContext;
    name: string;
    description?: string;
    icon?: string;
    instructions?: string;
    defaultModel?: AiModelRequest | null;
  }): Promise<AiProject> {
    requireAiResourceCreation(input.subject);
    return sql.begin(async (tx) => {
      const rows = await withAiShortIdForDb(
        tx,
        "idx_ai_projects_short_id",
        (attempt, shortId) => attempt<ProjectRow[]>`
        INSERT INTO ai.projects (short_id, name, description, icon, instructions, default_model)
        VALUES (
          ${shortId}, ${input.name.trim()}, ${input.description?.trim() ?? ""}, ${input.icon?.trim() || "ti ti-folders"},
          ${input.instructions?.trim() ?? ""}, ${input.defaultModel ? JSON.stringify(AiModelRequestSchema.parse(input.defaultModel)) : null}::text::jsonb
        )
        RETURNING *
      `,
      );
      const created = await createAccess({ principal: principalForSubject(input.subject), permission: "admin" }, tx);
      if (!created.ok) throw new AiAccessRefusedError(created.error);
      await withAiShortIdForDb(
        tx,
        "idx_ai_project_access_short_id",
        (attempt, shortId) => attempt`
        INSERT INTO ai.project_access (project_id, access_id, short_id)
        VALUES (${rows[0]!.id}::uuid, ${created.data.id}::uuid, ${shortId})
      `,
      );
      return toProject(rows[0]!, capAiResourcePermission("admin", input.subject))!;
    });
  },

  async list(subject: AiResourceContext | null): Promise<AiProject[]> {
    const match = projectAccessMatch(subject);
    const rows = await sql<(ProjectRow & { permission: PermissionLevel })[]>`
      SELECT project.*, max(access.permission) AS permission
      FROM ai.projects project
      JOIN ai.project_access project_access ON project_access.project_id = project.id
      JOIN auth.access access ON access.id = project_access.access_id
      WHERE access.permission <> 'none' AND ${match}
      GROUP BY project.id
      ORDER BY lower(project.name), project.id
    `;
    return rows
      .map((row) => toProject(row, capAiResourcePermission(row.permission, subject)))
      .filter((project): project is AiProject => project !== null);
  },

  async resolveShortIds(projectIds: readonly string[], subject: AiResourceContext | null): Promise<Map<string, string>> {
    const ids = [...new Set(projectIds)];
    if (!ids.length) return new Map();
    const match = projectAccessMatch(subject);
    const rows = await sql<{ id: string; short_id: string }[]>`
      SELECT DISTINCT project.id, project.short_id
      FROM ai.projects project
      JOIN ai.project_access project_access ON project_access.project_id = project.id
      JOIN auth.access access ON access.id = project_access.access_id
      WHERE project.id = ANY(${toPgUuidArray(ids)}::uuid[])
        AND access.permission <> 'none' AND ${match}
    `;
    return new Map(rows.map((row) => [row.id, row.short_id]));
  },

  async scopeVersion(subject: AiResourceContext | null): Promise<string> {
    const projects = await this.list(subject);
    return projects
      .map((project) => `${project.shortId}:${project.permission}`)
      .sort()
      .join("|");
  },

  context: aiResourceEntry,
  get: loadProject,
  getByShortId: loadProjectByShortId,

  async update(
    projectId: string,
    subject: AiResourceContext | null,
    input: Partial<Pick<AiProject, "name" | "description" | "icon" | "instructions" | "defaultModel">>,
  ): Promise<AiProject | null> {
    const changesTrustedInstructions = Object.hasOwn(input, "instructions") || Object.hasOwn(input, "defaultModel");
    return sql.begin(async (tx) => {
      const minimum = changesTrustedInstructions ? "admin" : "write";
      const access = await lockProject(tx, projectId, subject, minimum);
      if (!access) return null;
      const target = projectIdFor(access.proof, minimum);
      const rows = await tx<ProjectRow[]>`
        UPDATE ai.projects
        SET name = COALESCE(${input.name?.trim() ?? null}, name),
            description = COALESCE(${input.description?.trim() ?? null}, description),
            icon = COALESCE(${input.icon?.trim() ?? null}, icon),
            instructions = COALESCE(${input.instructions?.trim() ?? null}, instructions),
            default_model = CASE
              WHEN ${Object.hasOwn(input, "defaultModel")} THEN ${input.defaultModel ? JSON.stringify(AiModelRequestSchema.parse(input.defaultModel)) : null}::text::jsonb
              ELSE default_model
            END,
            revision = revision + 1,
            updated_at = now()
        WHERE id = ${target}::uuid
        RETURNING *
      `;
      return rows[0] ? toProject(rows[0], await access.ctx.level(projectRule, target)) : null;
    });
  },

  async delete(projectId: string, subject: AiResourceContext | null): Promise<boolean> {
    return sql.begin(async (tx) => {
      const access = await lockProject(tx, projectId, subject, "admin");
      if (!access) return false;
      const target = projectIdFor(access.proof, "admin");
      const accessIds = (await tx<{ access_id: string }[]>`SELECT access_id FROM ai.project_access WHERE project_id = ${target}::uuid`).map(
        (row) => row.access_id,
      );
      await tx`DELETE FROM ai.projects WHERE id = ${target}::uuid`;
      if (accessIds.length) await tx`DELETE FROM auth.access WHERE id = ANY(${toPgUuidArray(accessIds)}::uuid[])`;
      return true;
    });
  },

  async snapshot(projectId: string, subject: AiResourceContext | null): Promise<AiProjectPromptSnapshot | null> {
    return sql.begin(async (tx) => {
      const [row] = await tx<ProjectRow[]>`SELECT * FROM ai.projects WHERE id = ${projectId}::uuid FOR SHARE`;
      if (!row) return null;
      const access = await authorizeProject(row.id, subject, "read", tx);
      if (!access) return null;
      const target = projectIdFor(access.proof, "read");
      const project = toProject(row, await access.ctx.level(projectRule, target));
      if (!project) return null;
      const [knowledgeRows, fileRows, referenceRows] = await Promise.all([
        tx<KnowledgeRow[]>`SELECT * FROM ai.project_knowledge WHERE project_id = ${target}::uuid ORDER BY updated_at DESC, id LIMIT 100`,
        tx<
          FileRow[]
        >`SELECT id, short_id, project_id, path, media_type, octet_length(bytes)::int AS size, updated_at FROM ai.project_files WHERE project_id = ${target}::uuid ORDER BY updated_at DESC, id`,
        tx<ReferenceRow[]>`SELECT * FROM ai.project_resource_refs WHERE project_id = ${target}::uuid ORDER BY created_at, id LIMIT 500`,
      ]);
      const knowledge = knowledgeRows.map(toKnowledge);
      const files = fileRows.map(toFile);
      const references = referenceRows.map(toReference);
      const lines = [
        `Project: ${project.name} (${project.shortId}, revision ${project.revision})`,
        project.description ? `Description: ${project.description}` : null,
        knowledge.length ? `Knowledge entries:\n${knowledge.map((item) => `- ${item.title} [${item.shortId}]`).join("\n")}` : null,
        files.length
          ? `Files (read-only below /project):\n${files
              .map((file) => `- ${mountAiProjectFilePath(file.path)} (${file.mediaType}, ${file.size} bytes) [${file.shortId}]`)
              .join("\n")}`
          : null,
        references.length
          ? `Cloud references (metadata only; use authorized app capabilities to read the source):\n${references
              .map((reference) => `- ${reference.label || reference.ref.id}: ${reference.ref.type}/${reference.ref.id}`)
              .join("\n")}`
          : null,
      ].filter(Boolean);
      return {
        id: project.shortId,
        name: project.name,
        revision: project.revision,
        instructions: project.instructions,
        context: lines.join("\n").slice(0, AI_PROJECT_PROMPT_MANIFEST_MAX_CHARS),
        references: references.map((reference) => reference.ref),
        defaultModel: project.defaultModel,
      };
    });
  },

  async listAccess(projectId: string, subject: AiResourceContext | null, locale?: string): Promise<AiProjectAccess[] | null> {
    const access = await authorizeProject(projectId, subject, "admin");
    if (!access) return null;
    return resolveDisplayNames(await listProjectAccess(projectIdFor(access.proof, "admin")), { canManageTarget: true, locale });
  },

  async grantAccess(
    projectId: string,
    subject: AiResourceContext | null,
    input: { principal: Principal; permission: AiProjectPermission },
    locale?: string,
  ): Promise<AiProjectAccess | null> {
    const entry = await sql.begin(async (tx) => {
      if (!subject || !(await lockAccessMutationAuthority({ subject: subject.accessSubject, principal: input.principal }, tx))) return null;
      const access = await lockProject(tx, projectId, subject, "admin");
      if (!access) return null;
      const target = projectIdFor(access.proof, "admin");
      return createProjectAccess(target, input, tx);
    });
    return entry ? (await resolveDisplayNames([entry], { canManageTarget: true, locale }))[0]! : null;
  },

  async updateAccess(
    projectId: string,
    accessId: string,
    subject: AiResourceContext | null,
    permission: AiProjectPermission,
  ): Promise<boolean> {
    return sql.begin(async (tx) => {
      if (
        !subject ||
        !(await lockAccessMutationAuthority(
          {
            subject: subject.accessSubject,
            accessId: sql`(SELECT access_id FROM ai.project_access WHERE project_id = ${projectId}::uuid AND short_id = ${accessId})`,
          },
          tx,
        ))
      )
        return false;
      const access = await lockProject(tx, projectId, subject, "admin");
      if (!access) return false;
      const target = projectIdFor(access.proof, "admin");
      return updateProjectAccess(target, accessId, permission, tx);
    });
  },

  async revokeAccess(projectId: string, accessId: string, subject: AiResourceContext | null): Promise<boolean> {
    return sql.begin(async (tx) => {
      if (
        !subject ||
        !(await lockAccessMutationAuthority(
          {
            subject: subject.accessSubject,
            accessId: sql`(SELECT access_id FROM ai.project_access WHERE project_id = ${projectId}::uuid AND short_id = ${accessId})`,
          },
          tx,
        ))
      )
        return false;
      const access = await lockProject(tx, projectId, subject, "admin");
      if (!access) return false;
      const target = projectIdFor(access.proof, "admin");
      return revokeProjectAccess(target, accessId, tx);
    });
  },

  admin: {
    async list(params: {
      search?: string;
      page?: number;
      perPage?: number;
    }): Promise<{ items: AiProjectAdminListItem[]; total: number; page: number; perPage: number }> {
      const perPage = Math.min(Math.max(params.perPage ?? 100, 1), 500);
      const page = Math.max(params.page ?? 1, 1);
      const offset = (page - 1) * perPage;
      const pattern = projectSearchPattern(params.search);
      const [countRow] = await sql<{ total: number }[]>`
        SELECT count(*)::int AS total
        FROM ai.projects project
        WHERE ${pattern}::text IS NULL
          OR lower(project.name) LIKE ${pattern} ESCAPE '\\'
          OR lower(project.description) LIKE ${pattern} ESCAPE '\\'
          OR lower(project.short_id) LIKE ${pattern} ESCAPE '\\'
      `;
      const rows = await sql<AdminProjectRow[]>`
        SELECT project.*,
               count(project_access.access_id)::int AS access_count,
               count(project_access.access_id) FILTER (WHERE access.permission = 'admin')::int AS admin_count
        FROM ai.projects project
        LEFT JOIN ai.project_access project_access ON project_access.project_id = project.id
        LEFT JOIN auth.access access ON access.id = project_access.access_id
        WHERE ${pattern}::text IS NULL
          OR lower(project.name) LIKE ${pattern} ESCAPE '\\'
          OR lower(project.description) LIKE ${pattern} ESCAPE '\\'
          OR lower(project.short_id) LIKE ${pattern} ESCAPE '\\'
        GROUP BY project.id
        ORDER BY project.updated_at DESC, project.id
        LIMIT ${perPage} OFFSET ${offset}
      `;
      return { items: rows.map(toAdminProject), total: countRow?.total ?? 0, page, perPage };
    },

    async summary(params: { search?: string } = {}): Promise<AiProjectAdminSummary> {
      const pattern = projectSearchPattern(params.search);
      const [row] = await sql<{ total: number; unmanaged: number; total_access: number }[]>`
        WITH filtered AS (
          SELECT project.id,
                 count(project_access.access_id)::int AS access_count,
                 count(project_access.access_id) FILTER (WHERE access.permission = 'admin')::int AS admin_count
          FROM ai.projects project
          LEFT JOIN ai.project_access project_access ON project_access.project_id = project.id
          LEFT JOIN auth.access access ON access.id = project_access.access_id
          WHERE ${pattern}::text IS NULL
            OR lower(project.name) LIKE ${pattern} ESCAPE '\\'
            OR lower(project.description) LIKE ${pattern} ESCAPE '\\'
            OR lower(project.short_id) LIKE ${pattern} ESCAPE '\\'
          GROUP BY project.id
        )
        SELECT count(*)::int AS total,
               count(*) FILTER (WHERE admin_count = 0)::int AS unmanaged,
               coalesce(sum(access_count), 0)::int AS total_access
        FROM filtered
      `;
      return { total: row?.total ?? 0, unmanaged: row?.unmanaged ?? 0, totalAccess: row?.total_access ?? 0 };
    },

    async getByShortId(shortId: string): Promise<AiProjectAdminListItem | null> {
      const rows = await sql<AdminProjectRow[]>`
        SELECT project.*,
               count(project_access.access_id)::int AS access_count,
               count(project_access.access_id) FILTER (WHERE access.permission = 'admin')::int AS admin_count
        FROM ai.projects project
        LEFT JOIN ai.project_access project_access ON project_access.project_id = project.id
        LEFT JOIN auth.access access ON access.id = project_access.access_id
        WHERE project.short_id = ${shortId}
        GROUP BY project.id
      `;
      return rows[0] ? toAdminProject(rows[0]) : null;
    },

    listAccess: async (projectId: string, locale?: string) =>
      resolveDisplayNames(await listProjectAccess(projectId), { canManageTarget: true, cloudAdmin: true, locale }),

    async grantAccess(
      projectId: string,
      input: { principal: Principal; permission: AiProjectPermission },
      actorId?: string,
      locale?: string,
    ): Promise<AiProjectAccess | null> {
      const entry = await sql.begin(async (tx) => {
        const [project] = await tx<ProjectRow[]>`SELECT * FROM ai.projects WHERE id = ${projectId}::uuid FOR UPDATE`;
        if (!project) return null;
        const result = await createProjectAccess(projectId, input, tx);
        if (result && actorId)
          await audit.record(
            {
              action: "ai.project.access.grant",
              outcome: "allowed",
              actor: { userId: actorId },
              target: { type: "ai_project", id: projectId },
            },
            tx,
          );
        return result;
      });
      return entry ? (await resolveDisplayNames([entry], { canManageTarget: true, cloudAdmin: true, locale }))[0]! : null;
    },

    async updateAccess(projectId: string, accessId: string, permission: AiProjectPermission, actorId?: string): Promise<boolean> {
      return sql.begin(async (tx) => {
        const [project] = await tx<ProjectRow[]>`SELECT * FROM ai.projects WHERE id = ${projectId}::uuid FOR UPDATE`;
        const result = project ? await updateProjectAccess(projectId, accessId, permission, tx) : false;
        if (result && actorId)
          await audit.record(
            {
              action: "ai.project.access.update",
              outcome: "allowed",
              actor: { userId: actorId },
              target: { type: "ai_project", id: projectId },
            },
            tx,
          );
        return result;
      });
    },

    async revokeAccess(projectId: string, accessId: string, actorId?: string): Promise<boolean> {
      return sql.begin(async (tx) => {
        const [project] = await tx<ProjectRow[]>`SELECT * FROM ai.projects WHERE id = ${projectId}::uuid FOR UPDATE`;
        const result = project ? await revokeProjectAccess(projectId, accessId, tx) : false;
        if (result && actorId)
          await audit.record(
            {
              action: "ai.project.access.revoke",
              outcome: "allowed",
              actor: { userId: actorId },
              target: { type: "ai_project", id: projectId },
            },
            tx,
          );
        return result;
      });
    },

    async delete(projectId: string, actorId?: string): Promise<boolean> {
      return sql.begin(async (tx) => {
        const [project] = await tx<ProjectRow[]>`SELECT * FROM ai.projects WHERE id = ${projectId}::uuid FOR UPDATE`;
        if (!project) return false;
        const accessIds = (
          await tx<{ access_id: string }[]>`SELECT access_id FROM ai.project_access WHERE project_id = ${projectId}::uuid`
        ).map((row) => row.access_id);
        await tx`DELETE FROM ai.projects WHERE id = ${projectId}::uuid`;
        if (accessIds.length) await tx`DELETE FROM auth.access WHERE id = ANY(${toPgUuidArray(accessIds)}::uuid[])`;
        if (actorId)
          await audit.record(
            { action: "ai.project.delete", outcome: "allowed", actor: { userId: actorId }, target: { type: "ai_project", id: projectId } },
            tx,
          );
        return true;
      });
    },
  },

  async listKnowledge(projectId: string, subject: AiResourceContext | null, query?: string): Promise<AiProjectKnowledge[]> {
    const access = await authorizeProject(projectId, subject, "read");
    if (!access) return [];
    const target = projectIdFor(access.proof, "read");
    const q = query?.trim() || null;
    const pattern = q ? `%${q.toLowerCase().replace(/[\\%_]/g, (char) => `\\${char}`)}%` : null;
    const rows = await sql<KnowledgeRow[]>`
      SELECT * FROM ai.project_knowledge
      WHERE project_id = ${target}::uuid
        AND (${q}::text IS NULL OR lower(title) LIKE ${pattern} ESCAPE '\\' OR lower(content) LIKE ${pattern} ESCAPE '\\'
          OR search_document @@ websearch_to_tsquery('simple', ${q ?? ""}))
      ORDER BY updated_at DESC, id
      LIMIT 100
    `;
    return rows.map(toKnowledge);
  },

  async getKnowledgeByShortId(projectId: string, shortId: string, subject: AiResourceContext | null): Promise<AiProjectKnowledge | null> {
    const access = await authorizeProject(projectId, subject, "read");
    if (!access) return null;
    const target = projectIdFor(access.proof, "read");
    const rows = await sql<KnowledgeRow[]>`
      SELECT * FROM ai.project_knowledge
      WHERE project_id = ${target}::uuid AND short_id = ${shortId}
      LIMIT 1
    `;
    return rows[0] ? toKnowledge(rows[0]) : null;
  },

  async createKnowledge(
    projectId: string,
    subject: AiResourceContext | null,
    input: { title: string; content: string },
  ): Promise<AiProjectKnowledge | null> {
    return sql.begin(async (tx) => {
      const access = await lockProject(tx, projectId, subject, "write");
      if (!access) return null;
      const target = projectIdFor(access.proof, "write");
      const rows = await withAiShortIdForDb(
        tx,
        "idx_ai_project_knowledge_short_id",
        (attempt, shortId) => attempt<KnowledgeRow[]>`
        INSERT INTO ai.project_knowledge (short_id, project_id, title, content, created_by_user_id)
        VALUES (${shortId}, ${target}::uuid, ${input.title.trim()}, ${input.content.trim()}, ${actorUserId(subject)}::uuid)
        RETURNING *
      `,
      );
      await touchProject(tx, target);
      return toKnowledge(rows[0]!);
    });
  },

  async updateKnowledge(
    projectId: string,
    knowledgeId: string,
    subject: AiResourceContext | null,
    input: { title?: string; content?: string },
  ): Promise<AiProjectKnowledge | null> {
    return sql.begin(async (tx) => {
      const access = await lockProject(tx, projectId, subject, "write");
      if (!access) return null;
      const target = projectIdFor(access.proof, "write");
      const rows = await tx<KnowledgeRow[]>`
        UPDATE ai.project_knowledge
        SET title = COALESCE(${input.title?.trim() ?? null}, title), content = COALESCE(${input.content?.trim() ?? null}, content), updated_at = now()
        WHERE short_id = ${knowledgeId} AND project_id = ${target}::uuid
        RETURNING *
      `;
      if (rows[0]) await touchProject(tx, target);
      return rows[0] ? toKnowledge(rows[0]) : null;
    });
  },

  async deleteKnowledge(projectId: string, knowledgeId: string, subject: AiResourceContext | null): Promise<boolean> {
    return sql.begin(async (tx) => {
      const access = await lockProject(tx, projectId, subject, "write");
      if (!access) return false;
      const target = projectIdFor(access.proof, "write");
      const rows = await tx<{ id: string }[]>`
        DELETE FROM ai.project_knowledge WHERE short_id = ${knowledgeId} AND project_id = ${target}::uuid RETURNING id
      `;
      if (rows[0]) await touchProject(tx, target);
      return Boolean(rows[0]);
    });
  },

  async listFiles(
    projectId: string,
    subject: AiResourceContext | null,
    page?: { after?: string; limit: number },
  ): Promise<AiProjectFile[]> {
    const access = await authorizeProject(projectId, subject, "read");
    if (!access) return [];
    const target = projectIdFor(access.proof, "read");
    if (page && (!Number.isInteger(page.limit) || page.limit < 1 || page.limit > 1000)) throw new Error("Invalid file page limit");
    return (
      await sql<
        FileRow[]
      >`SELECT id, short_id, project_id, path, media_type, size, updated_at FROM ai.project_files WHERE project_id = ${target}::uuid AND path > ${page?.after ?? ""} ORDER BY path LIMIT ${page?.limit ?? 500}`
    ).map(toFile);
  },

  async writeFile(
    projectId: string,
    subject: AiResourceContext | null,
    input: { path: string; mediaType: string; bytes: Uint8Array; expectedVersion?: string | null },
  ): Promise<AiProjectFile | null> {
    if (!(await authorizeProject(projectId, subject, "write"))) return null;
    if (input.bytes.byteLength > AI_PROJECT_FILE_MAX_BYTES)
      throw new AiFileWriteError("STORAGE_FULL", "Project file exceeds the size limit; nothing was written.");
    const mimeType = input.mediaType.trim() || "application/octet-stream";
    const bytes = isAiImage(input.path, mimeType) ? stripImageMetadata(input.bytes) : input.bytes;
    const path = normalizeProjectPath(input.path);
    return sql.begin(async (tx) => {
      const access = await lockProject(tx, projectId, subject, "write");
      if (!access) return null;
      const target = projectIdFor(access.proof, "write");
      if (input.expectedVersion !== undefined) {
        const [existing] = await tx<
          (FileRow & { bytes: Uint8Array })[]
        >`SELECT id,short_id,project_id,path,media_type,size,updated_at,bytes FROM ai.project_files WHERE project_id=${target}::uuid AND path=${path}`;
        const version = existing ? aiFileContentVersion({ ...toFile(existing), bytes: existing.bytes }) : null;
        if (version !== input.expectedVersion) throw new AiFileVersionConflict();
      }
      const rows = await withAiShortIdForDb(
        tx,
        "idx_ai_project_files_short_id",
        (attempt, shortId) => attempt<FileRow[]>`
        INSERT INTO ai.project_files (short_id, project_id, path, media_type, bytes, size, created_by_user_id)
        VALUES (${shortId}, ${target}::uuid, ${path}, ${mimeType}, ${bytes}, ${bytes.byteLength}, ${actorUserId(subject)}::uuid)
        ON CONFLICT (project_id, path) DO UPDATE SET
          media_type = EXCLUDED.media_type, bytes = EXCLUDED.bytes, size = EXCLUDED.size, updated_at = now()
        RETURNING id, short_id, project_id, path, media_type, size, updated_at
      `,
      );
      await touchProject(tx, target);
      return toFile(rows[0]!);
    });
  },

  async readFile(
    projectId: string,
    fileId: string,
    subject: AiResourceContext | null,
  ): Promise<(AiProjectFile & { bytes: Uint8Array }) | null> {
    const access = await authorizeProject(projectId, subject, "read");
    if (!access) return null;
    const target = projectIdFor(access.proof, "read");
    const rows = await sql<(FileRow & { bytes: Uint8Array })[]>`
      SELECT id, short_id, project_id, path, media_type, size, updated_at, bytes FROM ai.project_files
      WHERE short_id = ${fileId} AND project_id = ${target}::uuid
    `;
    return rows[0] ? { ...toFile(rows[0]), bytes: rows[0].bytes } : null;
  },

  async readFileByPath(
    projectId: string,
    path: string,
    subject: AiResourceContext | null,
  ): Promise<(AiProjectFile & { bytes: Uint8Array }) | null> {
    const access = await authorizeProject(projectId, subject, "read");
    if (!access) return null;
    const target = projectIdFor(access.proof, "read");
    const normalized = normalizeProjectPath(path);
    const candidates = await sql<{ path: string }[]>`
      SELECT path FROM ai.project_files
      WHERE project_id = ${target}::uuid AND (path = ${normalized} OR normalize(path, NFC) = ${normalized})
      ORDER BY path = ${normalized} DESC LIMIT 3
    `;
    const stored = pickStoredAiFilePath(candidates, normalized);
    const rows = await sql<(FileRow & { bytes: Uint8Array })[]>`
      SELECT id, short_id, project_id, path, media_type, size, updated_at, bytes FROM ai.project_files
      WHERE path = ${stored} AND project_id = ${target}::uuid
    `;
    return rows[0] ? { ...toFile(rows[0]), bytes: rows[0].bytes } : null;
  },

  async deleteFile(projectId: string, fileId: string, subject: AiResourceContext | null): Promise<boolean> {
    if (!(await authorizeProject(projectId, subject, "write"))) return false;
    return sql.begin(async (tx) => {
      const access = await lockProject(tx, projectId, subject, "write");
      if (!access) return false;
      const target = projectIdFor(access.proof, "write");
      const rows = await tx<{ id: string }[]>`
        DELETE FROM ai.project_files WHERE short_id = ${fileId} AND project_id = ${target}::uuid RETURNING id
      `;
      if (rows[0]) await touchProject(tx, target);
      return Boolean(rows[0]);
    });
  },

  async listReferences(projectId: string, subject: AiResourceContext | null): Promise<AiProjectReference[]> {
    const access = await authorizeProject(projectId, subject, "read");
    if (!access) return [];
    const target = projectIdFor(access.proof, "read");
    return (
      await sql<ReferenceRow[]>`SELECT * FROM ai.project_resource_refs WHERE project_id = ${target}::uuid ORDER BY created_at, id LIMIT 500`
    ).map(toReference);
  },

  async createReference(
    projectId: string,
    subject: AiResourceContext | null,
    input: { ref: CloudResourceRef; label?: string },
  ): Promise<AiProjectReference | null> {
    return sql.begin(async (tx) => {
      const access = await lockProject(tx, projectId, subject, "write");
      if (!access) return null;
      const target = projectIdFor(access.proof, "write");
      const rows = await withAiShortIdForDb(
        tx,
        "idx_ai_project_resource_refs_short_id",
        (attempt, shortId) => attempt<ReferenceRow[]>`
        INSERT INTO ai.project_resource_refs (short_id, project_id, resource_type, resource_id, label)
        VALUES (${shortId}, ${target}::uuid, ${input.ref.type}, ${input.ref.id}, ${input.label?.trim() ?? ""})
        RETURNING *
      `,
      );
      await touchProject(tx, target);
      return toReference(rows[0]!);
    });
  },

  async deleteReference(projectId: string, referenceId: string, subject: AiResourceContext | null): Promise<boolean> {
    return sql.begin(async (tx) => {
      const access = await lockProject(tx, projectId, subject, "write");
      if (!access) return false;
      const target = projectIdFor(access.proof, "write");
      const rows = await tx<{ id: string }[]>`
        DELETE FROM ai.project_resource_refs WHERE short_id = ${referenceId} AND project_id = ${target}::uuid RETURNING id
      `;
      if (rows[0]) await touchProject(tx, target);
      return Boolean(rows[0]);
    });
  },
};
