import { type AuthContext, getDateConfig, getLocale } from "@k2b/cloud/server";
import { MinimalLayout } from "@k2b/cloud/ssr";
import { ssr } from "../config";
import type { PublicShare } from "../contracts";
import type { ShareAccessContext } from "../data/share-access";
import { FilesError, filesService } from "../service";
import { shareAccessContext } from "../service/share-access-context";
import { shareAccessCookie } from "../share-access-cookie";
import { installationName } from "./PublicFrame";
import { PublicShareView, publicShareTitle } from "./PublicShareView";
import { publicShareFacts } from "./public-facts";

const load = async (
  token: string,
  kind: "download" | "inbox",
  access?: string,
  context?: ShareAccessContext,
): Promise<PublicShare | null | "locked"> => {
  try {
    return await filesService.publicShare(token, kind, {}, access, context);
  } catch (error) {
    if (error instanceof FilesError && error.code === "share_password_required") return "locked";
    if (error instanceof FilesError && error.status === 404) return null;
    throw error;
  }
};

const publicPage = (kind: "download" | "inbox") =>
  ssr<AuthContext>(async (c) => {
    const token = c.req.param("token") ?? "";
    c.header("Cache-Control", "no-store");
    c.header("Referrer-Policy", "no-referrer");
    const share = await load(token, kind, shareAccessCookie(c), shareAccessContext(c));
    const locale = getLocale(c);
    if (!share) c.status(404);
    const facts = share && share !== "locked" ? publicShareFacts(share, { dateConfig: await getDateConfig(c), now: new Date() }) : [];
    c.get("page").title = publicShareTitle(share, locale);
    return () => (
      <MinimalLayout c={c} ui="v2" measure="task">
        <PublicShareView kind={kind} token={token} share={share} facts={facts} org={installationName(c.get("settings"))} locale={locale} />
      </MinimalLayout>
    );
  });
export const publicSharePage = publicPage("download");
export const publicInboxPage = publicPage("inbox");
