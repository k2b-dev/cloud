import { auth, getLocale } from "@k2b/cloud/server";
import { legalConsent } from "@k2b/cloud/services";
import { normalizeRedirectTo } from "@k2b/cloud/shared";
import { MinimalLayout } from "@k2b/cloud/ssr";
import { ssr } from "../../config";
import ConsentForm, { type ConsentDocument } from "./ConsentForm.island";
import { authMessages } from "./messages";

export default ssr(async (c) => {
  const t = authMessages.resolve([getLocale(c)]).t;
  const requested = normalizeRedirectTo(c.req.query("redirectTo")) ?? "/";
  const path = new URL(requested, c.req.url).pathname;
  const redirectTo = path === "/auth/continue" || path === "/auth/login" ? "/" : requested;
  const token = auth.session.getToken(c);
  if (token && (await auth.session.authenticateRequest(c, token))) return c.redirect(redirectTo, 302);
  const pending = await legalConsent.pending(c);
  if (!pending) return c.redirect(`/auth/login?${new URLSearchParams({ redirectTo })}`, 302);
  const { version, documents } = await legalConsent.documents();
  c.get("page").title = t.consentTitle;
  // each document opens at its legal page, which leads on to an operator's address elsewhere; the quiet line says
  // how long the installation's own text reads, or where the other one lives
  const docs: ConsentDocument[] = documents.map((document) => ({
    kind: document.kind,
    href: `/legal/${document.kind}`,
    meta:
      document.mode === "external"
        ? hostOf(document.value)
        : t.readingMinutes({ minutes: Math.max(1, Math.ceil(document.value.split(/\s+/).filter(Boolean).length / 200)) }),
  }));
  return () => (
    <MinimalLayout c={c} ui="v2" reception={{ width: "form" }}>
      <ConsentForm userId={pending.user.id} version={version} redirectTo={redirectTo} documents={docs} />
    </MinimalLayout>
  );
});

/** The host of an address for a quiet line, such as "example.org"; the address itself when it has none. */
const hostOf = (address: string) => {
  try {
    return new URL(address).host || address;
  } catch {
    return address;
  }
};
