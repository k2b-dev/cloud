// PORT (styled by `styles/folder.port.css`, placed inside a `Canvas`): the large picture of a file open beside its
// folder (cloud-dev/files-v2-mockup v4, image 02), inside the edge of its pane; a press shows it large.

export function DetailPreview(props: { src: string; label: string; onOpen: () => void }) {
  return (
    <div class="fz-detail-preview" data-port>
      <button type="button" onClick={() => props.onOpen()} aria-label={props.label}>
        <img src={props.src} alt="" loading="lazy" decoding="async" />
      </button>
    </div>
  );
}
