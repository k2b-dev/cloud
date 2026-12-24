import { Illustration } from "@k2b/ui/v2";
import type { PublicShare } from "../contracts";
import PublicInbox from "./PublicInbox.port.island";
import PublicShareList from "./PublicShare.port.island";
import PublicShareUnlock from "./PublicShareUnlock.port.island";
import { PublicGone, PublicTask } from "./public.port";
import { publicMessages } from "./public-messages";
import { sharePasswordMessages } from "./share-password-messages";

/**
 * The task of a share's visitor page (Empfang, cloud-dev/core-besucherseiten-v2 motifs 20 to 23), under the operator's
 * plate of the shared frame: a download link (one file with its picture, or a list), an upload inbox, the password of a
 * protected one, or the sentence of a link that no longer works.
 */
export function PublicShareView(props: {
  kind: "download" | "inbox";
  token: string;
  share: PublicShare | null | "locked";
  meta: string;
  locale: string;
}) {
  const t = publicMessages.resolve([props.locale]).t;
  const share = props.share;
  return share === "locked" ? (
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
    <PublicGone picture={<Illustration name="missing" />} title={t.goneTitle} text={t.goneText} />
  );
}

/** The column of the Empfang frame: a file or a list reads as a document, a password or a dead link as a form. */
export const publicShareWidth = (share: PublicShare | null | "locked"): "document" | "form" =>
  share && share !== "locked" ? "document" : "form";

/** The page's title: the share's, "Geschützte Freigabe" before its password, or the sentence of a dead link. */
export const publicShareTitle = (share: PublicShare | null | "locked", locale: string) =>
  share === "locked"
    ? sharePasswordMessages.resolve([locale]).t.unlockTitle
    : share
      ? share.title
      : publicMessages.resolve([locale]).t.goneTitle;
