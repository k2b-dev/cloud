import { lightboxRenderers, useLocale } from "@k2b/ui";
import { Lightbox } from "@k2b/ui/v2";
import { createMemo, Show } from "solid-js";
import { attachmentLightboxItem, type MailAttachment } from "../MailMessageAttachments";

export default function MailThreadFiles(props: {
  files: { file: MailAttachment; href: string }[];
  selected: string;
  select: (href: string | null) => void;
}) {
  const locale = useLocale();
  const items = createMemo(() => props.files.map(({ file, href }) => attachmentLightboxItem(file, href, locale())));
  const index = () => props.files.findIndex((entry) => entry.href === props.selected);
  return (
    <Show when={index() >= 0}>
      <Lightbox
        renderers={lightboxRenderers}
        items={items()}
        index={index()}
        onIndexChange={(i) => props.select(props.files[i]?.href ?? null)}
        onClose={() => props.select(null)}
      />
    </Show>
  );
}
