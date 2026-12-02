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
  const resolved = await gridsService.document.resolveDocumentLinkDownload(token);
  if (!resolved.ok) {
    c.status(404);
    c.get("page").title = resolveGridsMessages(locale).t.linkUnavailable;
    c.get("page").description = resolvePublicMessages(locale).t.documentGoneText;
    return () => (
      <MinimalLayout c={c} ui="v2" reception={{ width: "share", align: "middle" }}>
        <PublicDocumentShare />
      </MinimalLayout>
    );
  }

  const { document, link } = resolved.data;
  const facts = sharedDocumentFacts({
    document,
    expiresAt: link.expiresAt,
    downloadHref: `/share/grids/documents/${encodeURIComponent(token)}/download`,
    dateConfig: await getDateConfig(c),
    now: new Date(),
  });
  c.get("page").title = document.filename;
  c.get("page").description = resolveGridsMessages(locale).t.sharedDocumentDescription;

  return () => (
    <MinimalLayout c={c} ui="v2" reception={{ width: "document", align: "start" }}>
      <PublicDocumentShare document={facts} sharedBy={publicOrg(c.get("settings")).name} />
    </MinimalLayout>
  );
});
