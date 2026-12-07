import { notification } from "@k2b/cloud";
import { renderTemplate, settings } from "@k2b/cloud/services";
import { dates, i18n } from "@k2b/stdlib";
import { z } from "zod";

const messages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      confirmTitle: "Confirm your email",
      confirmBody: "Open the link in this email to send your account request. The link works once, for 24 hours.",
      confirmSubject: ({ appName }: { appName: string }) => `Confirm your account request for ${appName}`,
      confirmContent: ({ link }: { link: string }) =>
        `Someone asked for an account with this email. To send the request, confirm your email:\n\n[Confirm email](${link})\n\nThe link works once, for 24 hours. If you did not ask for an account, ignore this email.`,
      signInTitle: "Sign in to request an account",
      signInBody: "An account with this email already exists.",
      signInSubject: ({ appName }: { appName: string }) => `Your account request for ${appName}`,
      signInContent: ({ link }: { link: string }) =>
        `Someone asked for an account with this email, but an account with this email already exists. Sign in with it and ask for the account there:\n\n[Sign in and request](${link})\n\nIf you did not ask for an account, ignore this email.`,
      deniedTitle: "Account request declined",
      deniedBody: "Your account request was declined.",
      deniedSubject: ({ appName }: { appName: string }) => `Your account request for ${appName}`,
      deniedContent: ({ reason }: { reason: string }) => `Your account request was declined.\n\n${reason}`,
      welcomeTitle: "Your account is ready",
      welcomeBody: "Your FreeIPA account has been created.",
      welcomeSubject: ({ appName }: { appName: string }) => `Welcome to ${appName}`,
    },
    de: {
      confirmTitle: "E-Mail bestätigen",
      confirmBody: "Öffne den Link in dieser E-Mail, um deinen Kontoantrag zu senden. Der Link gilt einmal, 24 Stunden lang.",
      confirmSubject: ({ appName }) => `Kontoantrag für ${appName} bestätigen`,
      confirmContent: ({ link }) =>
        `Jemand hat mit dieser E-Mail ein Konto beantragt. Um den Antrag zu senden, bestätige deine E-Mail:\n\n[E-Mail bestätigen](${link})\n\nDer Link gilt einmal, 24 Stunden lang. Wenn du kein Konto beantragt hast, ignoriere diese E-Mail.`,
      signInTitle: "Zum Beantragen anmelden",
      signInBody: "Zu dieser E-Mail gibt es schon ein Konto.",
      signInSubject: ({ appName }) => `Dein Kontoantrag für ${appName}`,
      signInContent: ({ link }) =>
        `Jemand hat mit dieser E-Mail ein Konto beantragt, aber zu dieser E-Mail gibt es schon ein Konto. Melde dich damit an und beantrage das Konto dort:\n\n[Anmelden und beantragen](${link})\n\nWenn du kein Konto beantragt hast, ignoriere diese E-Mail.`,
      deniedTitle: "Kontoantrag abgelehnt",
      deniedBody: "Dein Kontoantrag wurde abgelehnt.",
      deniedSubject: ({ appName }) => `Dein Kontoantrag für ${appName}`,
      deniedContent: ({ reason }) => `Dein Kontoantrag wurde abgelehnt.\n\n${reason}`,
      welcomeTitle: "Dein Konto ist bereit",
      welcomeBody: "Dein FreeIPA-Konto wurde angelegt.",
      welcomeSubject: ({ appName }) => `Willkommen bei ${appName}`,
    },
  },
});

const text = (locale: string) => messages.resolve([locale]).t;
const appName = () => settings.get<string>("app.name");
const requiredEmail = { required: ["email"] } as const;
const presentation = (label: string, description: string) => ({ baseLocale: "en", translations: { de: { label, description } } });

/** Cloud's public address, where the links in these emails lead. */
export const cloudUrl = async (): Promise<string> => {
  const configured = await settings.get<string>("app.url");
  return (/^https?:\/\//.test(configured) ? configured : `https://${configured}`).replace(/\/+$/, "");
};

export const NOTIFICATIONS = {
  requestConfirm: notification({
    recipient: "email",
    label: "Account request confirmation",
    description: "Required: the link that confirms the email of an account request.",
    presentation: presentation("Bestätigung von Kontoanträgen", "Erforderlich: der Link, der die E-Mail eines Kontoantrags bestätigt."),
    delivery: requiredEmail,
    data: z.object({ link: z.url() }),
    render: (_, { locale }) => ({ title: text(locale).confirmTitle, body: text(locale).confirmBody }),
    email: async ({ link }, { locale }) => ({
      subject: text(locale).confirmSubject({ appName: await appName() }),
      content: text(locale).confirmContent({ link }),
    }),
  }),
  requestSignIn: notification({
    recipient: "email",
    label: "Account request for an existing account",
    description: "Required: asks the owner of an email that already has an account to sign in and request there.",
    presentation: presentation(
      "Kontoantrag zu bestehendem Konto",
      "Erforderlich: bittet bei einer E-Mail mit bestehendem Konto, sich anzumelden und dort zu beantragen.",
    ),
    delivery: requiredEmail,
    data: z.object({ link: z.url() }),
    render: (_, { locale }) => ({ title: text(locale).signInTitle, body: text(locale).signInBody }),
    email: async ({ link }, { locale }) => ({
      subject: text(locale).signInSubject({ appName: await appName() }),
      content: text(locale).signInContent({ link }),
    }),
  }),
  requestDenied: notification({
    recipient: "email",
    label: "Declined account requests",
    description: "Required: tells the person why an administrator declined the account request.",
    presentation: presentation(
      "Abgelehnte Kontoanträge",
      "Erforderlich: teilt mit, warum die Administration den Kontoantrag abgelehnt hat.",
    ),
    delivery: requiredEmail,
    data: z.object({ reason: z.string() }),
    render: (_, { locale }) => ({ title: text(locale).deniedTitle, body: text(locale).deniedBody }),
    email: async ({ reason }, { locale }) => ({
      subject: text(locale).deniedSubject({ appName: await appName() }),
      content: text(locale).deniedContent({ reason }),
    }),
  }),
  // To the request's email: a new account has no notification settings yet.
  welcome: notification({
    recipient: "email",
    label: "FreeIPA account onboarding",
    description: "Required onboarding details and the temporary password for a newly created FreeIPA account.",
    presentation: presentation(
      "Einrichtung von FreeIPA-Konten",
      "Erforderliche Zugangsdaten und das vorläufige Passwort für ein neu erstelltes FreeIPA-Konto.",
    ),
    delivery: requiredEmail,
    data: z.object({ uid: z.string(), temporaryPassword: z.string(), accountExpires: z.string().nullable() }),
    render: (_, { locale }) => ({ title: text(locale).welcomeTitle, body: text(locale).welcomeBody }),
    // The operator's welcome template, as for every FreeIPA account Core created so far.
    email: async ({ uid, temporaryPassword, accountExpires }, { locale }) => {
      const [template, contactEmail, name, baseUrl] = await Promise.all([
        settings.get<string>("mail.user_welcome_freeipa"),
        settings.get<string>("app.contact_email"),
        appName(),
        cloudUrl(),
      ]);
      return {
        subject: text(locale).welcomeSubject({ appName: name }),
        rawHtml: renderTemplate(template, {
          USERNAME: uid,
          PASSWORD: temporaryPassword,
          EXPIRY: accountExpires ? dates.formatDate(accountExpires, { locale }) : "",
          LOGIN_URL: `${baseUrl}/auth/login?method=ipa&ipa-uid=${encodeURIComponent(uid)}`,
          CONTACT_EMAIL: contactEmail,
          APP_NAME: name,
        }),
      };
    },
  }),
};
