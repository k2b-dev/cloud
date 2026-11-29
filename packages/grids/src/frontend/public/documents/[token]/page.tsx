import { type AuthContext, getDateConfig, getLocale } from "@k2b/cloud/server";
import { MinimalLayout } from "@k2b/cloud/ssr";
import { ssr } from "../../../../config";
import { gridsService } from "../../../../service";
import { resolveGridsMessages } from "../../../messages";
import { resolvePublicMessages } from "../../messages";
import { publicOrg } from "../../public-org";
import { sharedDocumentFacts } from "./document-facts";
import { PublicDocumentShare } from "./PublicDocumentShare";

export default ssr<AuthContext>(async (c) => {
  const token = c.req.param("token") ?? "";
  // the page carries the link's download address, so no cache keeps it (found or not), like a missing form
  c.header("Cache-Control", "private, no-store");
  const locale = getLocale(c);
  const org = publicOrg(c.get("settings"));
  const resolved = await gridsService.document.resolveDocumentLinkDownload(token);
  if (!resolved.ok) {
    c.status(404);
    c.get("page").title = resolveGridsMessages(locale).t.linkUnavailable;
    c.get("page").description = resolvePublicMessages(locale).t.documentGoneText;
    return () => (
      <MinimalLayout c={c} ui="v2">
        <PublicDocumentShare org={org} />
      </MinimalLayout>
    );
  }

  const { document, link, sharedBy } = resolved.data;
  const facts = sharedDocumentFacts({
    document,
    expiresAt: link.expiresAt,
    sharedBy,
    downloadHref: `/share/grids/documents/${encodeURIComponent(token)}/download`,
    dateConfig: await getDateConfig(c),
    now: new Date(),
  });
  c.get("page").title = document.filename;
  c.get("page").description = facts.sentence ?? resolveGridsMessages(locale).t.sharedDocumentDescription;

  return () => (
    <MinimalLayout c={c} ui="v2">
      <PublicDocumentShare org={org} document={facts} />
    </MinimalLayout>
  );
});
