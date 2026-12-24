import { type AiProject, type AiProjectFile, type AiProjectKnowledge, type AiProjectReference, aiProjects, aiSkills } from "@k2b/cloud/ai";
import type { RequestAuthority } from "@k2b/cloud/server";

export type AssistantProjectContextSnapshot = {
  projectId: string;
  knowledge: AiProjectKnowledge[];
  files: AiProjectFile[];
  references: AiProjectReference[];
  skills: NonNullable<Awaited<ReturnType<typeof aiSkills.projectSkills>>>;
};

export const loadAssistantProjectContextSnapshot = async (
  identity: RequestAuthority,
  projectOrId: string | { record: AiProject; entry: RequestAuthority },
  signal?: AbortSignal,
): Promise<AssistantProjectContextSnapshot | null> => {
  const entry = typeof projectOrId === "string" ? aiProjects.context(identity, signal) : projectOrId.entry;
  const project = typeof projectOrId === "string" ? await aiProjects.getByShortId(projectOrId, entry) : projectOrId.record;
  if (!project) return null;
  const projectId = project.shortId;
  const [knowledge, files, references, skills] = await Promise.all([
    aiProjects.listKnowledge(project.id, entry),
    aiProjects.listFiles(project.id, entry),
    aiProjects.listReferences(project.id, entry),
    aiSkills.projectSkills(project.id, entry, { authority: identity }),
  ]);
  return {
    projectId,
    skills: skills
      ? { ...skills, items: skills.items.map((skill) => ({ ...skill, id: skill.shortId })) }
      : { items: [], page: 1, hasNext: false },
    knowledge: knowledge.map((item) => ({ ...item, id: item.shortId, projectId })),
    files: files.map((item) => ({ ...item, id: item.shortId, projectId })),
    references: references.map((item) => ({ ...item, id: item.shortId, projectId })),
  };
};
