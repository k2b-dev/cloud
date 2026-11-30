import type { PublicShare } from "../contracts";
import { PublicFrame } from "./PublicFrame";
import PublicInbox from "./PublicInbox.island";
import PublicShareList from "./PublicShare.island";
import PublicShareUnlock from "./PublicShareUnlock.island";
import { PublicGone, PublicHead } from "./public.port";
import type { PublicFact } from "./public-facts";
import { publicMessages } from "./public-messages";
import { sharePasswordMessages } from "./share-password-messages";

/**
 * The visitor page of a share on v2: a download link, an upload inbox, the password of a protected one, or the
 * sentence of a link that no longer works, each in the reading column of the white page with the installation at the top.
 */
export function PublicShareView(props: {
  kind: "download" | "inbox";
  token: string;
  share: PublicShare | null | "locked";
  facts: PublicFact[];
  org: string;
  locale: string;
}) {
  const t = publicMessages.resolve([props.locale]).t;
  const password = sharePasswordMessages.resolve([props.locale]).t;
  const share = props.share;
  return (
    <PublicFrame org={props.org} via={t.sharedThrough} label={publicShareTitle(share, props.locale)}>
      {share === "locked" ? (
        <>
          <PublicHead icon="lock" title={password.unlockTitle} sentence={password.unlockHint} />
          <PublicShareUnlock token={props.token} kind={props.kind} />
        </>
      ) : share ? (
        props.kind === "inbox" ? (
          <PublicInbox token={props.token} share={share} facts={props.facts} />
        ) : (
          <PublicShareList token={props.token} share={share} facts={props.facts} />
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
