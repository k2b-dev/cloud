import { i18n } from "@k2b/stdlib";
import { useLocale } from "../intl/locale";

const qrMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      qrCameraPreview: "Camera preview for scanning a QR code",
      qrCameraStarting: "Starting camera…",
      qrCameraInstructions: "Point the camera at a QR code.",
      qrCameraStalled: "The camera is on, but its picture did not start.",
      qrCameraPrivacy: "Camera images stay on this device.",
    },
    de: {
      qrCameraPreview: "Kameravorschau zum Scannen eines QR-Codes",
      qrCameraStarting: "Kamera wird gestartet…",
      qrCameraInstructions: "Die Kamera auf einen QR-Code richten.",
      qrCameraStalled: "Die Kamera ist an, aber ihr Bild ist nicht gestartet.",
      qrCameraPrivacy: "Kamerabilder bleiben auf diesem Gerät.",
    },
  },
});

export type QrMessages = ReturnType<(typeof qrMessages)["resolve"]>["t"];

/** Resolved from the inherited render locale. */
export const useQrMessages = (): (() => QrMessages) => {
  const locale = useLocale();
  return () => qrMessages.resolve([locale()]).t;
};

export const checkQrMessages = () => qrMessages.check();
