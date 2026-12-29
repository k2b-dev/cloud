import { type Context, Hono, type MiddlewareHandler } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { getApp } from "../_internal/registry";
import { AuthenticatedPrincipalSchema } from "../contracts/shared";
import { type AuthContext, auth, err, fail, getLocale, ok, rateLimit, respond, v } from "../server";
import { appAccessDeniedBody } from "../server/middleware/app-access";
import { noTransform } from "../server/middleware/no-transform";
import { appAccessAuthority, canUseApp } from "../services/app-access";
import { recordAppAccessDenied } from "../services/app-access-metrics";
import { localizedAppName, registeredApp } from "../ssr/runtime";
import { aiProjects } from "./projects";
import { AiAccessRefusedError, AiResourceCredentialError } from "./projects-authorization";
import {
  AI_SKILL_DESCRIPTION_MAX_CHARS,
  AI_SKILL_EXTRA_FRONTMATTER_MAX_CHARS,
  AI_SKILL_INSTRUCTIONS_MAX_CHARS,
  AI_SKILL_NAME_MAX_CHARS,
  AI_SKILL_NAME_PATTERN,
  AI_SKILL_REFERENCE_MAX_CHARS,
  AI_SKILL_REFERENCE_MAX_ITEMS,
} from "./skill-format";
import {
  type AiSkill,
  AiSkillAppForbiddenError,
  AiSkillInputError,
  AiSkillLastAdminError,
  AiSkillRevisionConflictError,
  type AiSkillSummary,
  aiSkills,
} from "./skills";

const SkillReferenceSchema = z.object({
  path: z.string().trim().min(1).max(200),
  content: z.string().max(AI_SKILL_REFERENCE_MAX_CHARS),
});

const SkillFieldsSchema = z.object({
  name: z.string().trim().min(1).max(AI_SKILL_NAME_MAX_CHARS).regex(AI_SKILL_NAME_PATTERN),
  description: z.string().trim().min(1).max(AI_SKILL_DESCRIPTION_MAX_CHARS),
  instructions: z.string().trim().min(1).max(AI_SKILL_INSTRUCTIONS_MAX_CHARS),
  extraFrontmatter: z
    .record(z.string(), z.unknown())
    .default({})
    .refine((value) => JSON.stringify(value).length <= AI_SKILL_EXTRA_FRONTMATTER_MAX_CHARS, "Optional SKILL.md frontmatter is too large."),
  references: z.array(SkillReferenceSchema).max(AI_SKILL_REFERENCE_MAX_ITEMS).default([]),
});

const UpdateSkillSchema = SkillFieldsSchema.extend({ expectedRevision: z.number().int().positive() });
const SkillAccessSchema = z.object({ principal: AuthenticatedPrincipalSchema, permission: z.enum(["read", "write", "admin"]) });
const SkillAccessUpdateSchema = z.object({ permission: z.enum(["read", "write", "admin"]) });
const SkillEnabledSchema = z.object({ enabled: z.boolean() });

type RouteContext = Parameters<typeof localizedAppName>[0];
const publicSource = (c: RouteContext, source: AiSkillSummary["source"]): AiSkillSummary["source"] =>
  source ? { ...source, appName: localizedAppName(c, source.appId, source.appName), appIcon: registeredApp(c, source.appId)?.icon } : null;
const publicSummary =
  (c: RouteContext) =>
  (skill: AiSkillSummary): AiSkillSummary => ({ ...skill, id: skill.shortId, source: publicSource(c, skill.source) });
const publicSkill = (c: RouteContext, skill: AiSkill): AiSkill => ({ ...skill, id: skill.shortId, source: publicSource(c, skill.source) });

const isUniqueViolation = (error: unknown): boolean =>
  typeof error === "object" && error !== null && "code" in error && (error as { code?: unknown }).code === "23505";

const resourceSubject = (c: Context<AuthContext>) => ({
  actor: c.get("actor"),
  accessSubject: c.get("accessSubject"),
});

/** The Skills the request's person may use, as `GET /api/ai/skills` answers them: for a page's first picture. */
export const listPublicAiSkills = async <E extends AuthContext>(c: Context<E>): Promise<AiSkillSummary[]> =>
  (await aiSkills.list({ actor: c.get("actor"), accessSubject: c.get("accessSubject") }, { authority: appAccessAuthority(c) })).map(
    publicSummary(c),
  );

/**
 * One Skill as `GET /api/ai/skills/:skillId` answers it, and for a person who manages it its grants and its Projects
 * as `/access` and `/projects` answer them: for a page's first picture. Null when the person may not read it.
 */
export const loadPublicAiSkill = async <E extends AuthContext>(c: Context<E>, shortId: string) => {
  const subject = { actor: c.get("actor"), accessSubject: c.get("accessSubject") };
  const authority = appAccessAuthority(c);
  const skill = await aiSkills.getByShortId(shortId, subject, "read", authority);
  if (!skill) return null;
  const manages = skill.permission === "admin";
  const [access, projects] = manages
    ? await Promise.all([
        aiSkills.listAccess(skill.id, subject, authority, getLocale(c)),
        aiSkills.linkedProjects(skill.id, subject, authority),
      ])
    : [null, null];
  return {
    skill: publicSkill(c, skill),
    access,
    projects: projects ? projects.map((project) => ({ id: project.shortId, name: project.name })) : null,
  };
};

type AiSkillsRouteDependencies = {
  limit?: MiddlewareHandler<AuthContext>;
  authenticate?: MiddlewareHandler<AuthContext>;
};

// Core exempts this mixed router from its method-independent public-path gate.
// Only list/get are brokers; management retains Core entry and its user-backed policy.
const requireCoreAccess: MiddlewareHandler<AuthContext> = async (c, next) => {
  const core = await getApp("core").catch(() => null);
  const allowed = core && (await canUseApp(appAccessAuthority(c), core).catch(() => false));
  if (!allowed) {
    if (core) recordAppAccessDenied(core.id);
    c.header("Cache-Control", "private, no-store");
    c.header("X-Cloud-App-Access-Denied", "core");
    return c.json(appAccessDeniedBody(core ?? { id: "core", name: "Cloud" }), 403);
  }
  await next();
};

const buildAiSkillsRoutes = (dependencies: AiSkillsRouteDependencies = {}) =>
  new Hono<AuthContext>()
    // The list combines skills from separate grants; the writer of one can rename it next to another skill's text.
    .use("*", noTransform())
    .onError((error, c) => {
      if (error instanceof AiResourceCredentialError) return respond(c, fail(err.forbidden(error.message)));
      if (error instanceof AiAccessRefusedError) return respond(c, fail(error.refusal));
      if (error instanceof AiSkillAppForbiddenError) return respond(c, fail(err.forbidden(error.message)));
      if (error instanceof HTTPException) return error.getResponse();
      throw error;
    })
    .use(dependencies.limit ?? rateLimit())
    .use("*", dependencies.authenticate ?? auth.requireRole("authenticated"))
    .get(
      "/",
      v(
        "query",
        z
          .object({ q: z.string().trim().max(200).optional(), name: z.string().trim().max(64).optional() })
          .refine(({ q, name }) => q === undefined || name === undefined, "Use either q or name, not both."),
      ),
      async (c) => {
        const subject = resourceSubject(c);
        const { q, name } = c.req.valid("query");
        const skills =
          name !== undefined
            ? (await aiSkills.list(subject, { name, authority: appAccessAuthority(c) })).map(publicSummary(c))
            : q === undefined
              ? await listPublicAiSkills(c)
              : (await aiSkills.search(subject, q, 30, { authority: appAccessAuthority(c) })).skills.map(publicSummary(c));
        return respond(c, ok({ skills }));
      },
    )
    .get("/:skillId", async (c) => {
      const skill = await aiSkills.getByShortId(c.req.param("skillId")!, resourceSubject(c), "read", appAccessAuthority(c));
      return skill ? respond(c, ok({ skill: publicSkill(c, skill) })) : respond(c, fail(err.notFound("Skill")));
    })
    .use("*", requireCoreAccess)
    .use("*", auth.requireUser())
    .get(
      "/project-links/:projectId",
      v(
        "query",
        z.object({
          q: z.string().max(200).default(""),
          page: z.coerce.number().int().min(1).max(100000).default(1),
          available: z.enum(["true", "false"]).default("false"),
        }),
      ),
      async (c) => {
        const subject = aiProjects.context(auth.getAuthority(c), c.req.raw.signal),
          query = c.req.valid("query");
        const project = await aiProjects.getByShortId(c.req.param("projectId")!, subject, query.available === "true" ? "admin" : "read");
        const result = project
          ? await aiSkills.projectSkills(project.id, subject, {
              query: query.q,
              page: query.page,
              available: query.available === "true",
              authority: appAccessAuthority(c),
            })
          : null;
        return result
          ? respond(c, ok({ ...result, items: result.items.map(publicSummary(c)) }))
          : respond(c, fail(err.notFound("Project")));
      },
    )
    .get("/:skillId/projects", async (c) => {
      const subject = resourceSubject(c);
      const skill = await aiSkills.getByShortId(c.req.param("skillId")!, subject, "admin", appAccessAuthority(c));
      const projects = skill ? await aiSkills.linkedProjects(skill.id, subject, appAccessAuthority(c)) : null;
      return projects
        ? respond(c, ok({ projects: projects.map((project) => ({ id: project.shortId, name: project.name })) }))
        : respond(c, fail(err.notFound("Skill")));
    })
    .put("/:skillId/projects/:projectId", v("json", z.object({ linked: z.boolean() }).strict()), async (c) => {
      const subject = aiProjects.context(auth.getAuthority(c), c.req.raw.signal);
      const [skill, project] = await Promise.all([
        aiSkills.getByShortId(c.req.param("skillId")!, subject, "admin", appAccessAuthority(c)),
        aiProjects.getByShortId(c.req.param("projectId")!, subject, "admin"),
      ]);
      const linked = c.req.valid("json").linked;
      return skill && project && (await aiSkills.linkProject(skill.id, project.id, linked, subject, appAccessAuthority(c)))
        ? respond(c, ok({ linked }))
        : respond(c, fail(err.notFound("Skill or Project")));
    })
    .post("/", dependencies.authenticate ?? auth.requireRole("authenticated"), v("json", SkillFieldsSchema), async (c) => {
      const subject = resourceSubject(c);
      if (!subject) return respond(c, fail(err.forbidden("Skills require an authenticated access subject.")));
      try {
        return respond(
          c,
          ok({ skill: publicSkill(c, await aiSkills.create({ subject, ...c.req.valid("json") }, appAccessAuthority(c))) }),
          201,
        );
      } catch (error) {
        if (isUniqueViolation(error)) return respond(c, fail(err.conflict("A skill with this name already exists.")));
        if (error instanceof AiSkillInputError) return respond(c, fail(err.badInput(error.message)));
        throw error;
      }
    })
    .put("/:skillId", v("json", UpdateSkillSchema), async (c) => {
      const existing = await aiSkills.getByShortId(c.req.param("skillId")!, resourceSubject(c), "write", appAccessAuthority(c));
      if (!existing) return respond(c, fail(err.notFound("Skill")));
      try {
        const skill = await aiSkills.update(existing.id, resourceSubject(c), c.req.valid("json"), appAccessAuthority(c));
        return skill ? respond(c, ok({ skill: publicSkill(c, skill) })) : respond(c, fail(err.notFound("Skill")));
      } catch (error) {
        if (isUniqueViolation(error)) return respond(c, fail(err.conflict("A skill with this name already exists.")));
        if (error instanceof AiSkillRevisionConflictError) return respond(c, fail(err.conflict(error.message)));
        if (error instanceof AiSkillInputError) return respond(c, fail(err.badInput(error.message)));
        throw error;
      }
    })
    .delete("/:skillId", async (c) => {
      const skill = await aiSkills.getByShortId(c.req.param("skillId")!, resourceSubject(c), "admin", appAccessAuthority(c));
      return skill && (await aiSkills.delete(skill.id, resourceSubject(c), appAccessAuthority(c)))
        ? respond(c, ok({ deleted: true }))
        : respond(c, fail(err.notFound("Skill")));
    })
    .put("/:skillId/enabled", dependencies.authenticate ?? auth.requireRole("authenticated"), v("json", SkillEnabledSchema), async (c) => {
      const subject = resourceSubject(c);
      const skill = await aiSkills.getByShortId(c.req.param("skillId")!, subject, "read", appAccessAuthority(c));
      const enabled = skill ? await aiSkills.setEnabled(skill.id, subject, c.req.valid("json").enabled, appAccessAuthority(c)) : null;
      return enabled === null ? respond(c, fail(err.notFound("Skill"))) : respond(c, ok({ enabled }));
    })
    .get("/:skillId/access", async (c) => {
      const skill = await aiSkills.getByShortId(c.req.param("skillId")!, resourceSubject(c), "admin", appAccessAuthority(c));
      const access = skill ? await aiSkills.listAccess(skill.id, resourceSubject(c), appAccessAuthority(c), getLocale(c)) : null;
      return access ? respond(c, ok({ access })) : respond(c, fail(err.notFound("Skill")));
    })
    .post("/:skillId/access", v("json", SkillAccessSchema), async (c) => {
      const skill = await aiSkills.getByShortId(c.req.param("skillId")!, resourceSubject(c), "admin", appAccessAuthority(c));
      const access = skill
        ? await aiSkills.grantAccess(skill.id, resourceSubject(c), c.req.valid("json"), undefined, appAccessAuthority(c), getLocale(c))
        : null;
      return access ? respond(c, ok({ access }), 201) : respond(c, fail(err.notFound("Skill")));
    })
    .patch("/:skillId/access/:accessId", v("json", SkillAccessUpdateSchema), async (c) => {
      const skill = await aiSkills.getByShortId(c.req.param("skillId")!, resourceSubject(c), "admin", appAccessAuthority(c));
      try {
        return skill &&
          (await aiSkills.updateAccess(
            skill.id,
            c.req.param("accessId")!,
            resourceSubject(c),
            c.req.valid("json").permission,
            undefined,
            appAccessAuthority(c),
          ))
          ? respond(c, ok({ updated: true }))
          : respond(c, fail(err.notFound("Access entry")));
      } catch (error) {
        if (error instanceof AiSkillLastAdminError) return respond(c, fail(err.conflict(error.message)));
        throw error;
      }
    })
    .delete("/:skillId/access/:accessId", async (c) => {
      const skill = await aiSkills.getByShortId(c.req.param("skillId")!, resourceSubject(c), "admin", appAccessAuthority(c));
      try {
        return skill &&
          (await aiSkills.revokeAccess(skill.id, c.req.param("accessId")!, resourceSubject(c), undefined, appAccessAuthority(c)))
          ? respond(c, ok({ deleted: true }))
          : respond(c, fail(err.notFound("Access entry")));
      } catch (error) {
        if (error instanceof AiSkillLastAdminError) return respond(c, fail(err.conflict(error.message)));
        throw error;
      }
    });

export const aiSkillsRoutes = buildAiSkillsRoutes();
/** @internal Test seam. */
export const __buildAiSkillsRoutesForTest = buildAiSkillsRoutes;
export type AiSkillsRoutes = typeof aiSkillsRoutes;
