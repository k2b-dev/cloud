import { i18n } from "@k2b/stdlib";
import { useLocale } from "../intl/locale";

const installMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      installApp: "Install app",
      installNative: ({ appName }: { appName: string }) =>
        `Your browser can install ${appName}. Confirm installation in the dialog that opens next.`,
      installRequested: "Installation requested. Follow your browser’s instructions.",
      installFailed: "The installation dialog could not be opened.",
      installOpenShare: "Open Share",
      installOpenShareDetail: "Tap the Share button in Safari. It may be inside the More menu.",
      installHomeScreen: "Add to Home Screen",
      installHomeScreenDetail: "Scroll through the actions and choose “Add to Home Screen”.",
      installConfirmAdd: "Confirm Add",
      installConfirmAddDetail: "Keep “Open as Web App” enabled if shown, then tap “Add”.",
      installOpenShareBrowserDetail: "In Chrome, tap Share in the address bar. In Firefox or Edge, open the menu, then Share.",
      installSafariFallback: "Don’t see “Add to Home Screen”? This page may be open inside another app. Open it in Safari.",
      installSafariMenu: "Open the Safari menu",
      installSafariMenuDetail: "On your Mac, open File or click Share in Safari.",
      installAddDock: "Add to Dock",
      installAddDockDetail: "Choose “Add to Dock”, then confirm “Add”. Available in Safari on macOS Sonoma or later.",
      installBrowserMenu: "Open the browser menu",
      installBrowserMenuDetail: "Use the menu beside the address bar.",
      installAndroidDetail: "Choose “Install app” or “Add to Home screen”, then follow the browser’s instructions.",
      installBrowserDetail: "Look for “Install app” in the menu or an installation icon in the address bar.",
      installUnavailable: "No installation option? You can keep using the browser or try another browser that supports installation.",
      installAppleInAppTitle: "Open this page in Safari",
      installAppleInAppDetail: ({ appName }: { appName: string }) =>
        `This page is open inside another app, which can’t install ${appName}. In that app’s menu (••• or Share), choose “Open in Safari”, or copy the link and paste it into Safari.`,
      installInAppTitle: "Open this page in your browser",
      installInAppDetail: ({ appName }: { appName: string }) =>
        `This page is open inside another app, which can’t install ${appName}. In that app’s menu, choose “Open in Chrome” or “Open in browser”, or copy the link and paste it into Chrome.`,
      installAppleBrowserTitle: "Safari works best",
      installAppleBrowserDetail: "This browser installs through Share → Add to Home Screen. If that isn’t there, open this page in Safari.",
      installAndroidBrowserTitle: "Chrome works best",
      installAndroidBrowserDetail:
        "In this browser, look for “Install” or “Add to Home screen” in the menu. If that isn’t there, open this page in Chrome.",
      installSamsungTitle: "Install with Chrome",
      installSamsungDetail: ({ appName }: { appName: string }) =>
        `On Samsung phones, Samsung Internet builds its own app package, which Android 14 and later may block as “built for an older version of Android”. That warning is about the package, not about ${appName}. Chrome installs ${appName} without it. Without Chrome, use this browser’s menu and continue through that warning.`,
      installOpenChrome: "Open in Chrome",
      installCopyLink: "Copy link",
      installLinkCopied: "Link copied",
      installCopyFailed: "The link could not be copied. Copy this address manually:",
    },
    de: {
      installApp: "App installieren",
      installNative: ({ appName }) => `Dieser Browser kann ${appName} installieren. Die Installation im nächsten Dialog bestätigen.`,
      installRequested: "Installation angefragt. Den Hinweisen des Browsers folgen.",
      installFailed: "Der Installationsdialog konnte nicht geöffnet werden.",
      installOpenShare: "Teilen öffnen",
      installOpenShareDetail: "In Safari auf Teilen tippen. Der Eintrag kann im Mehr-Menü liegen.",
      installHomeScreen: "Zum Home-Bildschirm",
      installHomeScreenDetail: "Durch die Aktionen scrollen und „Zum Home-Bildschirm“ wählen.",
      installConfirmAdd: "Hinzufügen bestätigen",
      installConfirmAddDetail: "„Als Web-App öffnen“ aktiviert lassen, falls angezeigt, und auf „Hinzufügen“ tippen.",
      installOpenShareBrowserDetail:
        "In Chrome in der Adressleiste auf Teilen tippen. In Firefox oder Edge das Menü und dann Teilen öffnen.",
      installSafariFallback: "Kein „Zum Home-Bildschirm“? Dann ist die Seite vielleicht in einer anderen App geöffnet. In Safari öffnen.",
      installSafariMenu: "Safari-Menü öffnen",
      installSafariMenuDetail: "Auf dem Mac in Safari „Ablage“ öffnen oder auf Teilen klicken.",
      installAddDock: "Zum Dock hinzufügen",
      installAddDockDetail: "„Zum Dock hinzufügen“ wählen und mit „Hinzufügen“ bestätigen. Verfügbar in Safari ab macOS Sonoma.",
      installBrowserMenu: "Browser-Menü öffnen",
      installBrowserMenuDetail: "Das Menü neben der Adressleiste öffnen.",
      installAndroidDetail: "„App installieren“ oder „Zum Startbildschirm hinzufügen“ wählen und den Hinweisen des Browsers folgen.",
      installBrowserDetail: "Im Menü nach „App installieren“ oder in der Adressleiste nach einem Installationssymbol suchen.",
      installUnavailable:
        "Keine Installationsoption? Die App weiter im Browser nutzen oder einen Browser wählen, der die Installation unterstützt.",
      installAppleInAppTitle: "Diese Seite in Safari öffnen",
      installAppleInAppDetail: ({ appName }) =>
        `Diese Seite ist in einer anderen App geöffnet, die ${appName} nicht installieren kann. Im Menü dieser App (••• oder Teilen) „In Safari öffnen“ wählen oder den Link kopieren und in Safari einfügen.`,
      installInAppTitle: "Diese Seite im Browser öffnen",
      installInAppDetail: ({ appName }) =>
        `Diese Seite ist in einer anderen App geöffnet, die ${appName} nicht installieren kann. Im Menü dieser App „In Chrome öffnen“ oder „Im Browser öffnen“ wählen oder den Link kopieren und in Chrome einfügen.`,
      installAppleBrowserTitle: "Am besten mit Safari",
      installAppleBrowserDetail:
        "In diesem Browser über Teilen → Zum Home-Bildschirm installieren. Fehlt der Eintrag, diese Seite in Safari öffnen.",
      installAndroidBrowserTitle: "Am besten mit Chrome",
      installAndroidBrowserDetail:
        "Im Browser-Menü nach „Installieren“ oder „Zum Startbildschirm hinzufügen“ suchen. Fehlt der Eintrag, diese Seite in Chrome öffnen.",
      installSamsungTitle: "Mit Chrome installieren",
      installSamsungDetail: ({ appName }) =>
        `Auf Samsung-Handys erstellt Samsung Internet ein eigenes App-Paket, das Android ab Version 14 als „für eine ältere Android-Version entwickelt“ blockieren kann. Diese Warnung betrifft das Paket, nicht ${appName}. Mit Chrome lässt sich ${appName} ohne diese Warnung installieren. Ohne Chrome das Menü dieses Browsers nutzen und trotz dieser Warnung fortfahren.`,
      installOpenChrome: "In Chrome öffnen",
      installCopyLink: "Link kopieren",
      installLinkCopied: "Link kopiert",
      installCopyFailed: "Der Link konnte nicht kopiert werden. Diese Adresse manuell kopieren:",
    },
  },
});

export type InstallMessages = ReturnType<(typeof installMessages)["resolve"]>["t"];

/** Resolved from the inherited render locale. */
export const useInstallMessages = (): (() => InstallMessages) => {
  const locale = useLocale();
  return () => installMessages.resolve([locale()]).t;
};

export const checkInstallMessages = () => installMessages.check();
