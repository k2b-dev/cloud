import { LocaleProvider } from "@k2b/ui";
import { render } from "solid-js/web";
import type { PublicShare } from "../contracts";
import PublicShareList from "./PublicShare.port.island";

declare global {
  interface Window {
    mountPublicShare: (props: { token: string; share: PublicShare; meta: string }) => void;
  }
}

// @k2b/ssr mounts an island by replacing its server markup with the first client render.
// Keep the frame in place and exercise that same boundary before the preview has arrived.
window.mountPublicShare = (props) => {
  const host = document.querySelector("solid-island:has(.fp-task)");
  if (!host) throw new Error("Missing public share island");
  host.replaceChildren();
  render(
    () => (
      <LocaleProvider locale="de">
        <PublicShareList {...props} />
      </LocaleProvider>
    ),
    host,
  );
};
