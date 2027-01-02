import { Hono, type MiddlewareHandler } from "hono";
import { z } from "zod";
import { aiAppSkills } from "../ai/app-skill-store";
import { AiAccessRefusedError } from "../ai/projects-authorization";
import { AiSkillInputError, AiSkillLastAdminError, AiSkillRevisionConflictError, aiSkills } from "../ai/skills";
import { AuthenticatedPrincipalSchema } from "../contracts/shared";
import { type AuthContext, auth, err, fail, getLocale, ok, respond, v } from "../server";
import { noTransform } from "../server/middleware/no-transform";

const ListSkillsSchema = z
  .object({
    search: z.string().trim().max(200).optional(),
    page: z.coerce.number().int().min(1).default(1),
    perPage: z.coerce.number().int().min(1).max(500).default(100),
  })
  .strict();
const SkillAccessSchema = z.object({ principal: AuthenticatedPrincipalSchema, permission: z.enum(["read", "write", "admin"]) }).strict();
const SkillAccessUpdateSchema = z.object({ permission: z.enum(["read", "write", "admin"]) }).strict();

const notFound = (c: Parameters<typeof respond>[0], noun: string) => respond(c, fail(err.notFound(noun)));
const conflict = (c: Parameters<typeof respond>[0], error: Error) => respond(c, { ok: false, error: error.message, status: 409 as const });

const ConfirmedSchema = z.object({ confirmed: z.literal(true) }).strict();

const installAppSkill = async (c: Parameters<typeof respond>[0], install: () => Promise<boolean>) => {
  try {
    return (await install()) ? respond(c, ok({ installed: true })) : notFound(c, "App Skill");
  } catch (error) {
    if (error instanceof AiSkillRevisionConflictError) return conflict(c, error);
    if (error instanceof AiSkillInputError) return respond(c, fail(err.badInput(error.message)));
    throw error;
  }
};

export const createAdminAiSkillsRoutes = (authenticate: MiddlewareHandler<AuthContext> = auth.requireRole("admin")) =>
  new Hono<AuthContext>()
    .onError((error, c) => {
      if (error instanceof AiAccessRefusedError) return respond(c, fail(error.refusal));
      throw error;
    })
    .use("*", noTransform())
    .use("*", authenticate)
    .get("/", v("query", ListSkillsSchema), async (c) => {
      const query = c.req.valid("query");
      const [skills, summary, appSkillIssues] = await Promise.all([
        aiSkills.admin.list(query),
        aiSkills.admin.summary({ search: query.search }),
        aiAppSkills.appSkillIssues(),
      ]);
      return respond(
        c,
        ok({
          ...skills,
          items: skills.items.map((skill) => ({ ...skill, id: skill.shortId })),
          summary,
          appSkillIssues,
        }),
      );
    })
    .get("/:skillId/app-version", async (c) => {
      const skill = await aiSkills.admin.getByShortId(c.req.param("skillId")!);
      if (!skill) return notFound(c, "Skill");
      const version = await aiAppSkills.appVersion(skill.id);
      return version ? respond(c, ok(version)) : notFound(c, "Skill");
    })
    .post(
      "/:skillId/reset",
      v(
        "json",
        z
          .object({
            expectedRevision: z.number().int().positive(),
            expectedAppVersion: z.string().regex(/^[a-f0-9]{64}$/),
            confirmed: z.literal(true),
          })
          .strict(),
      ),
      async (c) => {
        const skill = await aiSkills.admin.getByShortId(c.req.param("skillId")!);
        if (!skill) return notFound(c, "Skill");
        try {
          const input = c.req.valid("json");
          return (await aiAppSkills.reset(skill.id, input.expectedRevision, input.expectedAppVersion))
            ? respond(c, ok({ updated: true }))
            : notFound(c, "Skill");
        } catch (error) {
          if (error instanceof AiSkillRevisionConflictError) return conflict(c, error);
          if (error instanceof AiSkillInputError) return respond(c, fail(err.badInput(error.message)));
          throw error;
        }
      },
    )
    .post("/apps/:appId/skills/:name/restore", v("json", ConfirmedSchema), (c) =>
      installAppSkill(c, () => aiAppSkills.restore(c.req.param("appId")!, c.req.param("name")!)),
    )
    .post("/apps/:appId/skills/:name/adopt", v("json", ConfirmedSchema), (c) =>
      installAppSkill(c, () => aiAppSkills.adopt(c.req.param("appId")!, c.req.param("name")!)),
    )
    .get("/:skillId/projects", async (c) => {
      const skill = await aiSkills.admin.getByShortId(c.req.param("skillId")!);
      if (!skill) return notFound(c, "Skill");
      const projects = await aiSkills.admin.linkedProjects(skill.id, {
        actor: c.get("actor"),
        accessSubject: c.get("accessSubject"),
      });
      return respond(c, ok({ projects: projects.map((project) => ({ id: project.shortId, name: project.name })) }));
    })
    .get("/:skillId/access", async (c) => {
      const skill = await aiSkills.admin.getByShortId(c.req.param("skillId")!);
      return skill ? respond(c, ok({ access: await aiSkills.admin.listAccess(skill.id, getLocale(c)) })) : notFound(c, "Skill");
    })
    .post("/:skillId/access", v("json", SkillAccessSchema), async (c) => {
      const skill = await aiSkills.admin.getByShortId(c.req.param("skillId")!);
      if (!skill) return notFound(c, "Skill");
      const access = await aiSkills.admin.grantAccess(skill.id, c.req.valid("json"), getLocale(c), c.get("accessSubject"));
      return access ? respond(c, ok({ access }), 201) : notFound(c, "Skill");
    })
    .patch("/:skillId/access/:accessId", v("json", SkillAccessUpdateSchema), async (c) => {
      const skill = await aiSkills.admin.getByShortId(c.req.param("skillId")!);
      if (!skill) return notFound(c, "Skill");
      try {
        return (await aiSkills.admin.updateAccess(skill.id, c.req.param("accessId")!, c.req.valid("json").permission))
          ? respond(c, ok({ updated: true }))
          : notFound(c, "Access entry");
      } catch (error) {
        if (error instanceof AiSkillLastAdminError) return conflict(c, error);
        throw error;
      }
    })
    .delete("/:skillId/access/:accessId", async (c) => {
      const skill = await aiSkills.admin.getByShortId(c.req.param("skillId")!);
      if (!skill) return notFound(c, "Skill");
      try {
        return (await aiSkills.admin.revokeAccess(skill.id, c.req.param("accessId")!))
          ? respond(c, ok({ deleted: true }))
          : notFound(c, "Access entry");
      } catch (error) {
        if (error instanceof AiSkillLastAdminError) return conflict(c, error);
        throw error;
      }
    })
    .delete("/:skillId", async (c) => {
      const skill = await aiSkills.admin.getByShortId(c.req.param("skillId")!);
      if (!skill) return notFound(c, "Skill");
      return (await aiSkills.admin.delete(skill.id)) ? respond(c, ok({ deleted: true })) : notFound(c, "Skill");
    });

export default createAdminAiSkillsRoutes();
