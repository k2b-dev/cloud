import type { PublicShare } from "../contracts";
import { PublicFrame } from "./PublicFrame";
import PublicInbox from "./PublicInbox.island";
import PublicShareList from "./PublicShare.island";
import PublicShareUnlock from "./PublicShareUnlock.island";
import { PublicGone, PublicTask } from "./public.port";
import { publicMessages } from "./public-messages";
import { sharePasswordMessages } from "./share-password-messages";

/**
 * The visitor page of a share (Empfang, cloud-dev/core-besucherseiten-v2 motifs 20 to 23): a download link (one file
 * with its picture, or a list), an upload inbox, the password of a protected one, or the sentence of a link that no
 * longer works. A file or a list takes the wide column, a password or a dead link the narrow one.
 */
export function PublicShareView(props: {
  kind: "download" | "inbox";
  token: string;
  share: PublicShare | null | "locked";
  meta: string;
  org: string;
  locale: string;
}) {
  const t = publicMessages.resolve([props.locale]).t;
  const share = props.share;
  return (
    <PublicFrame
      org={props.org}
      via={t.sharedThrough}
      label={publicShareTitle(share, props.locale)}
      width={share && share !== "locked" ? "wide" : "narrow"}
    >
      {share === "locked" ? (
        <PublicTask>
          <PublicShareUnlock token={props.token} kind={props.kind} />
        </PublicTask>
      ) : share ? (
        props.kind === "inbox" ? (
          <PublicInbox token={props.token} share={share} meta={props.meta} />
        ) : (
          <PublicShareList token={props.token} share={share} meta={props.meta} />
        )
      ) : (
        <PublicGone title={t.goneTitle} text={t.goneText} />
      )}
    </PublicFrame>
  );
}

/** The page's title: the share's, "Geschützte Freigabe" before its password, or the sentence of a dead link. */
export const publicShareTitle = (share: PublicShare | null | "locked", locale: string) =>
  share === "locked"
    ? sharePasswordMessages.resolve([locale]).t.unlockTitle
    : share
      ? share.title
      : publicMessages.resolve([locale]).t.goneTitle;
