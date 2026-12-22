import { type JSX, Show } from "solid-js";
import { Button } from "../actions/Button";
import { useUiMessages } from "../intl/messages";
import { createQrCamera, type QrCameraOptions } from "./qr-camera";
import { useQrMessages } from "./qr-messages";

export type { QrScannerError } from "./qr-camera";
export type QrScannerProps = QrCameraOptions & { class?: string };

/**
 * Scans a QR code with the rear camera. Each mount owns exactly one camera session, which stops when the scanner
 * unmounts, the page is hidden, or a result is accepted. The scanning engine loads only when the scanner mounts.
 * Decoded content is never logged.
 */
export function QrScanner(props: QrScannerProps): JSX.Element {
  const qrMessages = useQrMessages();
  const uiMessages = useUiMessages();
  const { attach, starting, stalled, invalid, retry } = createQrCamera(props);
  return (
    <div class={props.class ? `k2b-qr-scanner ${props.class}` : "k2b-qr-scanner"}>
      <div class="k2b-qr-scanner__preview" data-invalid={invalid() || undefined}>
        {/* Live camera preview contains no prerecorded speech or audio. */}
        <video ref={attach} autoplay muted playsinline aria-label={qrMessages().qrCameraPreview} />
      </div>
      <p role="status">
        {stalled()
          ? qrMessages().qrCameraStalled
          : starting()
            ? qrMessages().qrCameraStarting
            : (props.instructions ?? qrMessages().qrCameraInstructions)}
      </p>
      <Show when={stalled()}>
        <Button type="button" size="sm" variant="secondary" class="k2b-qr-scanner__retry" onClick={retry}>
          {uiMessages().tryAgain}
        </Button>
      </Show>
      <Show when={!starting()}>
        <p class="k2b-qr-scanner__note">{qrMessages().qrCameraPrivacy}</p>
      </Show>
    </div>
  );
}

export default QrScanner;
