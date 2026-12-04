/** Who receives a public form's answers. The shared reception frame draws the identity. */
export type PublicOrg = { name: string; logo?: string };

/**
 * The installation that shares a public page, from the request's settings snapshot (which carries Core's app metadata):
 * its configured name ("Cloud" without one) and its sign.
 */
export const publicOrg = (settings: unknown): PublicOrg => {
  const app = settings && typeof settings === "object" && "app" in settings ? settings.app : undefined;
  const name = app && typeof app === "object" && "name" in app && typeof app.name === "string" ? app.name.trim() : "";
  return { name: name || "Cloud", logo: "/branding/logo" };
};
