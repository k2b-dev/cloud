import { Canvas, Pane } from "@k2b/ui/v2";
import type { PublicShare } from "../contracts";
import { PublicFrame } from "./PublicFrame";
import PublicInbox from "./PublicInbox.port.island";
import PublicShareList from "./PublicShare.port.island";
import PublicShareUnlock from "./PublicShareUnlock.port.island";
import { PublicGone, PublicHead } from "./public.port";
import type { PublicFact } from "./public-facts";
import { publicMessages } from "./public-messages";
import { sharePasswordMessages } from "./share-password-messages";

/**
 * The visitor page of a share on v2: a download link, an upload inbox, the password of a protected one, or the
 * sentence of a link that no longer works, each in the reading column of the white page with the installation at the top:
 * a `Canvas` holds the ported markup (`public.port.tsx`, the port islands), a white page with the mockup's reading
 * column of 680 px.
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
    <PublicFrame org={props.org} via={t.sharedThrough}>
      <Pane label={publicShareTitle(share, props.locale)}>
        <Canvas label={publicShareTitle(share, props.locale)}>
          <div class="fp-pub">
            <div class="fp-pub-col">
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
            </div>
          </div>
        </Canvas>
      </Pane>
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
