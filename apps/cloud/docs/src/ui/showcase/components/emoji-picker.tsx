import { EmojiPicker, Popover } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

export default showcase(EmojiPicker, {
  lead: "A search and a grid of all emoji, for a popover or a dialog.",
  start: { open: true, trigger: "words" },
  options: [{ name: "trigger", label: "Button", values: { words: "With words", icon: "Icon only" } }],
  variants: {
    "Emoji for a project": {},
    "Icon button": { trigger: "icon" },
    Closed: { open: false },
  },
  opens: "Open",
  height: 460,
  example: (p) => {
    const [open, setOpen] = createSignal(false);
    const [emoji, setEmoji] = createSignal("🌲");
    const pick = (next: string) => {
      setEmoji(next);
      setOpen(false);
    };
    return p.trigger === "words" ? (
      <Popover title="Emoji of the project" open={open()} onOpenChange={setOpen} content={<EmojiPicker onPick={pick} />}>
        {emoji()} Lake house
      </Popover>
    ) : (
      <Popover icon="mood-smile" label="Add an emoji" open={open()} onOpenChange={setOpen} content={<EmojiPicker onPick={pick} />} />
    );
  },
});
