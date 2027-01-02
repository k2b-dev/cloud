import { Picture } from "@k2b/ui/v2";
import { AVATAR_SHAPE_SET_VERSION, type RobotAvatar } from "../../contracts/avatar";
import { renderAvatarSvg } from "../../shared/avatar-art";

/** The robot of the picture, always the same one. */
const friendly: RobotAvatar = {
  v: AVATAR_SHAPE_SET_VERSION,
  kind: "robot",
  head: "square",
  antenna: "ball",
  eyes: "happy",
  mouth: "smile",
  body: "buttons",
  color: "blue",
  bg: "sky",
};
const robot = `data:image/svg+xml,${encodeURIComponent(renderAvatarSvg(friendly))}`;

/** A person, their robot, and what it works on, for the first visit. */
export const PersonMotif = (props: { name: string; image: string | undefined }) => (
  <div class="cloud-account-motif" data-port aria-hidden="true">
    <Picture.Row>
      <Picture.Faces people={[{ name: props.name, image: props.image }]} />
      <Picture.Gap dotted />
      <Picture.Faces people={[{ name: "", image: robot }]} />
      <Picture.Gap dotted />
      <Picture.Sign icon="note" color="var(--k2-data-amber)" />
    </Picture.Row>
  </div>
);
