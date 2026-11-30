/**
 * The browser's session generation cookie. Its random value changes whenever this browser's session cookie is set
 * or cleared; it holds no secret and grants nothing. `@k2b/ssr/nav` shows an early-fetched page only while it is
 * unchanged.
 */
export const SESSION_GENERATION_COOKIE = "cloud_sg";
