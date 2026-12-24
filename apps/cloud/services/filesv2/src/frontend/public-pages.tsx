import { type AuthContext, getDateConfig, getLocale } from "@k2b/cloud/server";
import { MinimalLayout } from "@k2b/cloud/ssr";
import { ssr } from "../config";
import type { PublicShare } from "../contracts";
import type { ShareAccessContext } from "../data/share-access";
import { FilesError, filesService } from "../service";
import { shareAccessContext } from "../service/share-access-context";
import { shareAccessCookie } from "../share-access-cookie";
import { PublicShareView, publicShareTitle, publicShareWidth } from "./PublicShareView";
import { publicShareMeta } from "./public-facts";

const load = async (
  token: string,
  kind: "download" | "inbox",
  access?: string,
  context?: ShareAccessContext,
): Promise<PublicShare | null | "locked"> => {
  try {
    const share = await filesService.publicShare(token, kind, {}, access, context);
    // A link that shares one folder opens on what the folder holds (mockup 21), not on a list of that one folder.
    const only = share.kind === "download" && share.items.length === 1 && !share.next ? share.items[0] : undefined;
    return only?.directory ? await filesService.publicShare(token, kind, { path: only.path }, access) : share;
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
    const meta = share && share !== "locked" ? publicShareMeta(share, { dateConfig: await getDateConfig(c) }) : "";
    c.get("page").title = publicShareTitle(share, locale);
    return () => (
      <MinimalLayout
        c={c}
        ui="v2"
        reception={{ width: publicShareWidth(share), align: !share ? "middle" : share === "locked" ? "center" : "start" }}
      >
        <PublicShareView kind={kind} token={token} share={share} meta={meta} locale={locale} />
      </MinimalLayout>
    );
  });
export const publicSharePage = publicPage("download");
export const publicInboxPage = publicPage("inbox");
