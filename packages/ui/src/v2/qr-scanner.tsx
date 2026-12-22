import { Show } from "solid-js";
import { createQrCamera, type QrCameraOptions } from "../inputs/qr-camera";
import { useQrMessages } from "../inputs/qr-messages";
import { useUiMessages } from "../intl/messages";
import { Button } from "./button";

export type { QrScannerError } from "../inputs/qr-camera";
export type QrScannerProps = QrCameraOptions & {
  /** After rejecting a code, replace the instructions with a short correction while the camera keeps scanning. */
  error?: string;
};

/**
 * Mount after a deliberate start action. Each mount requests one camera,
 * loads recognition on demand and releases the stream on exit. Validate the
 * untrusted result in the app. Keep a manual alternative next to the scanner.
 */
export function QrScanner(props: QrScannerProps) {
  const t = useQrMessages();
  const ui = useUiMessages();
  const camera = createQrCamera(props);
  const status = () =>
    camera.stalled() ? t().qrCameraStalled : camera.starting() ? t().qrCameraStarting : (props.instructions ?? t().qrCameraInstructions);
  return (
    <div class="k2-qr-scanner" data-k2-part="QrScanner">
      <div class="k2-qr-preview" data-invalid={camera.invalid() || undefined}>
        {/* A live camera feed has no prerecorded speech. */}
        <video ref={camera.attach} autoplay muted playsinline aria-label={t().qrCameraPreview} />
      </div>
      <Show when={!camera.starting() && !camera.stalled() && props.error} fallback={<span role="status">{status()}</span>}>
        {(error) => <span role="alert">{error()}</span>}
      </Show>
      <Show when={camera.stalled()}>
        <Button icon="refresh" onClick={camera.retry}>
          {ui().tryAgain}
        </Button>
      </Show>
      <Show when={!camera.starting()}>
        <span class="k2-qr-privacy">{t().qrCameraPrivacy}</span>
      </Show>
    </div>
  );
}
