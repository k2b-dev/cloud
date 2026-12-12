// PORT (styled by `styles/folder.port.css`, placed inside a `Canvas`): the large picture of a file open beside its
// folder (cloud-dev/files-v2-mockup v4, image 02); a press shows it large.

export function DetailPreview(props: { src: string; label: string; onOpen: () => void }) {
  return (
    <button type="button" class="fz-detail-preview" data-port onClick={() => props.onOpen()} aria-label={props.label}>
      <img src={props.src} alt="" loading="lazy" decoding="async" />
    </button>
  );
}
