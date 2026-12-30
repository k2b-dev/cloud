import { Picture } from "@k2b/ui/v2";
import { robotAvatarFromSeed } from "../../contracts/avatar";
import { renderAvatarSvg } from "../../shared/avatar-art";

/** The robot of the picture: always the same one, so the server and the browser draw it alike. */
const robot = `data:image/svg+xml,${encodeURIComponent(renderAvatarSvg(robotAvatarFromSeed("service-accounts")))}`;

/** A person, their robot, and what it works on, for the first visit. */
export const PersonMotif = (props: { name: string; image: string | undefined }) => (
  <div class="cloud-account-motif" data-port aria-hidden="true">
    <Picture.Faces people={[{ name: props.name, image: props.image }]} />
    <Picture.Gap dotted />
    <Picture.Faces people={[{ name: "", image: robot }]} />
    <Picture.Gap dotted />
    <Picture.Sign icon="note" color="var(--k2-data-amber)" />
  </div>
);
