export const AI_SKILL_FILE_MOUNT = "/skills";

export const aiSkillFilePathFromMount = (path: string): string | null => {
  if (path === AI_SKILL_FILE_MOUNT) return "";
  return path.startsWith(`${AI_SKILL_FILE_MOUNT}/`) ? path.slice(AI_SKILL_FILE_MOUNT.length + 1) : null;
};

export const mountAiSkillFilePath = (path: string): string => `${AI_SKILL_FILE_MOUNT}/${path.replace(/^\/+/, "")}`;
