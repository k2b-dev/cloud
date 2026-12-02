import { i18n } from "@k2b/stdlib";

export const authMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      consentTitle: "Before you start",
      consentDescription: "Please review and accept the terms for this Cloud. You only need to do this once.",
      consentPrivacyJoin: "and have read the",
      consentPrivacyEnd: ".",
      consentContinue: "Accept and continue",
      consentCancel: "Cancel and sign out",
      consentFailed: "Could not save your choice. Please try again.",
      consentChanged: "The documents have changed. Reload this page and review them again.",
      consentReload: "Reload documents",
      consentChangedTitle: ({ which }: { which: "terms" | "privacy" | "both" }): string =>
        which === "terms"
          ? "Changed terms of service"
          : which === "privacy"
            ? "Changed privacy policy"
            : "Changed terms and privacy policy",
      consentChangedLede: ({ which, date }: { which: "terms" | "privacy" | "both"; date: string }): string =>
        which === "terms"
          ? `Since you agreed on ${date}, the terms of service have changed. Please confirm them to continue.`
          : which === "privacy"
            ? `Since you agreed on ${date}, the privacy policy has changed. Please confirm it to continue.`
            : `Since you agreed on ${date}, the terms of service and the privacy policy have changed. Please confirm them to continue.`,
      consentChangedCheck: ({ which }: { which: "terms" | "privacy" | "both" }): string =>
        which === "terms"
          ? "I accept the changed terms of service."
          : which === "privacy"
            ? "I have read the changed privacy policy."
            : "I accept the changed terms of service and have read the changed privacy policy.",
      consentChangedOn: ({ date }: { date: string | null }) => (date ? `Changed on ${date}` : "Changed"),
      consentAsOf: ({ date }: { date: string }) => `As of ${date}`,
      consentUnchanged: "Unchanged",
      consentNew: "What's new:",
      consentReadTerms: "Read the terms of service",
      consentReadPrivacy: "Read the privacy policy",
      appLoginIntro: "Confirm your sign-in in your paired app.",
      emailLoginIntro: "We will email you a sign-in link.",
      passwordLoginIntro: "Sign in with your FreeIPA password.",
      useEmailInstead: "Use an email link instead",
      usePasswordInstead: "Use your FreeIPA password instead",
      noLoginAvailable: "This sign-in option is unavailable. Contact your administrator or use your invitation link.",
      signedOutIdle: "You were signed out because nobody worked at this shared workstation for a while.",
      idleCleanupFailed: "Your data in this browser could not be fully removed. Try again before you leave this workstation.",
      sharedWorkstationHint:
        "This is a shared workstation: it remembers nothing about your sign-in and signs you out after a while without input.",
      restoreLoginTitle: "Local Login accounts are disabled",
      restoreLoginConfirmation:
        "Re-enable access for all local Login accounts to recover administration. Login visibility remains unchanged.",
      adminToken: "Admin token",
      guest: "Guest",
      token: "Token",
      emailExample: "you@example.org",
      adminTokenDescription: "Use the emergency admin token configured for this instance.",
      completeEmailSignIn: "Complete email sign-in",
      verifyingEmailLink: "We are verifying the sign-in link from your email.",
      signIn: "Sign in",
      loginFailed: ({ status }: { status: number }) => `Sign-in failed (${status})`,
      signedOutWhileSigningIn: "You were signed out everywhere while signing in. Sign in again.",
      passwordChangedSignInAgain:
        "Your password was changed. You were signed out everywhere in the meantime. Sign in with your new password.",
      requestFailed: "The request failed.",
      invalidToken: "The code is invalid or has expired.",
      loginCode: "Sign-in code",
      termsPrefix: "I accept the",
      terms: "Terms of Service",
      privacyJoin: "and the",
      privacy: "Privacy Policy",
      verifying: "Verifying",
      verify: "Verify",
      emailAddress: "Email address",
      emailOrUsername: "Email or username",
      emailOrUsernamePlaceholder: "eva or eva@example.org",
      selfRegistrationEmailDescription:
        "Use your email address or username. A guest account is created automatically when you first sign in with a new email address.",
      existingEmailDescription: "Use the email address or username of your existing Cloud account.",
      sendLoginLink: "Send sign-in link",
      selfRegistrationHint: "New to Cloud? Enter your email address. A guest account is created automatically when you first sign in.",
      existingAccountHint: "New accounts are set up by your administrator.",
      passwordExpiredRedirect: "Your password has expired. Redirecting…",
      freeIpaBanner: ({ appName }: { appName: string }) => `Use your FreeIPA username and password to sign in to ${appName}.`,
      thisApp: "this app",
      usernameOrEmail: "Username or email",
      usernamePlaceholder: "e.g. eva or eva@example.org",
      password: "Password",
      passwordDescription: "Use the password for your organization account.",
      resetPassword: "Reset password",
      passkeysUnsupported: "This browser does not support passkeys.",
      passkeyStartFailed: "Could not start passkey sign-in.",
      passkeyLoginFailed: "Passkey sign-in failed.",
      passwordsDoNotMatch: "The passwords do not match.",
      passwordChangeFailed: "Could not change the password.",
      username: "Username",
      organizationUsernameDescription: "Use your organization short name, for example your FreeIPA uid.",
      usernameShortPlaceholder: "e.g. eva",
      currentPassword: "Current password",
      currentPasswordDescription: "Enter the temporary or expired password you used to start this process.",
      setPassword: "Set password",
      setNewPassword: "Set a new password",
      expiredPasswordDescription: "Your current password is expired or temporary. Choose a replacement to continue.",
      secure: "Secure",
      resetFailed: "Could not reset the password.",
      requestNewResetLink: "Request a new reset link",
      passwordChangedSignOutFailed: "Password changed. Signing out your other sign-ins did not work.",
      signOutOthersRetryHint:
        "Other browsers, the Cloud app, the command line and apps may still be signed in. Try again before you continue.",
      signingOutOthers: "Signing out",
      tryAgain: "Try again",
      continueWithoutSignOut: "Continue anyway",
      resetRequestFailed: "Could not request a password reset.",
      organizationEmailDescription: "Use the email address attached to your organization account.",
      sendResetLink: "Send reset link",
      resetYourPassword: "Reset your password",
      resetLinkDescription: "This link only changes your password. It does not sign you in until the change succeeds.",
      resetRequestDescription: "We will send a short-lived reset link if this email belongs to an eligible organization account.",
      signedOut: "You are signed out.",
      or: "or",
      accountKind: "Account type",
      withPasskey: "With a passkey",
      waitingForPasskey: "Waiting for the passkey …",
      passkeyLede: "Confirm with your passkey in your browser's window.",
      withApp: "With the app",
      signInHelp: "Help signing in",
      forgotPassword: "Forgot your password?",
      checkInbox: "Check your inbox",
      linkSentLede: ({ address }: { address: string }) =>
        `If ${address} can sign in by email, an email with a link and a code is on its way. Both are valid for a few minutes.`,
      codeFromEmail: "Or enter the code from the email",
      noMailHint: "Nothing arrived? Check your spam folder or ask your administrator.",
      otherAddress: "Enter another address",
      backToSignInLink: "Back to sign-in",
      adminTokenHint: "Only for emergencies, when no other sign-in works.",
      readingMinutes: ({ minutes }: { minutes: number }) => (minutes === 1 ? "About 1 minute" : `About ${minutes} minutes`),
      readingMinutesAfter: ({ minutes }: { minutes: number }) => (minutes === 1 ? "about 1 minute" : `about ${minutes} minutes`),
      resetSentLede: ({ address }: { address: string }) =>
        `If the password for ${address} can be reset, a link is on its way. It is valid for 15 minutes.`,
      noResetMailHint: "No message arrived? Check your spam folder or ask your administrator.",
      resendResetLink: "Send the link again",
      invalidCredentials: "The username or password is wrong.",
      accountNotReady: "Your account is not available yet. Try again in a few minutes.",
      accountUnknown: "There is no account with this name.",
      accountDisabled: "This kind of account cannot sign in here. Ask your administrator.",
      accountExpired: "Your account has expired. Ask your administrator.",
      accountLocked: "Your account is locked. Ask your administrator.",
      accountOutOfScope: "Your account may not sign in to this Cloud. Ask your administrator.",
      directoryUnavailable: "The account directory cannot be reached right now. Try again in a moment.",
    },
    de: {
      consentTitle: "Bevor du startest",
      consentDescription: "Bitte prüfe und bestätige die Nutzungsbedingungen dieser Cloud. Dieser Schritt ist nur einmal nötig.",
      consentPrivacyJoin: "und habe die",
      consentPrivacyEnd: " gelesen.",
      consentContinue: "Bestätigen und weiter",
      consentCancel: "Abbrechen und abmelden",
      consentFailed: "Deine Auswahl konnte nicht gespeichert werden. Bitte versuche es erneut.",
      consentChanged: "Die Dokumente wurden geändert. Lade die Seite neu und prüfe sie erneut.",
      consentReload: "Dokumente neu laden",
      consentChangedTitle: ({ which }) =>
        which === "terms"
          ? "Geänderte Nutzungsbedingungen"
          : which === "privacy"
            ? "Geänderte Datenschutzerklärung"
            : "Geänderte Nutzungsbedingungen und Datenschutzerklärung",
      consentChangedLede: ({ which, date }) =>
        which === "terms"
          ? `Seit deiner Zustimmung am ${date} haben sich die Nutzungsbedingungen geändert. Bestätige sie bitte, dann geht es weiter.`
          : which === "privacy"
            ? `Seit deiner Zustimmung am ${date} hat sich die Datenschutzerklärung geändert. Bestätige sie bitte, dann geht es weiter.`
            : `Seit deiner Zustimmung am ${date} haben sich die Nutzungsbedingungen und die Datenschutzerklärung geändert. Bestätige sie bitte, dann geht es weiter.`,
      consentChangedCheck: ({ which }) =>
        which === "terms"
          ? "Ich akzeptiere die geänderten Nutzungsbedingungen."
          : which === "privacy"
            ? "Ich habe die geänderte Datenschutzerklärung gelesen."
            : "Ich akzeptiere die geänderten Nutzungsbedingungen und habe die geänderte Datenschutzerklärung gelesen.",
      consentChangedOn: ({ date }) => (date ? `Geändert am ${date}` : "Geändert"),
      consentAsOf: ({ date }) => `Stand ${date}`,
      consentUnchanged: "Unverändert",
      consentNew: "Das ist neu:",
      consentReadTerms: "Nutzungsbedingungen lesen",
      consentReadPrivacy: "Datenschutzerklärung lesen",
      appLoginIntro: "Bestätige deine Anmeldung in deiner gekoppelten App.",
      emailLoginIntro: "Wir senden dir einen Link zur Anmeldung.",
      passwordLoginIntro: "Melde dich mit deinem FreeIPA-Passwort an.",
      useEmailInstead: "Stattdessen E-Mail-Link nutzen",
      usePasswordInstead: "Stattdessen FreeIPA-Passwort nutzen",
      noLoginAvailable: "Diese Anmeldung ist nicht verfügbar. Wende dich an die Administration oder nutze deinen Einladungslink.",
      signedOutIdle: "Du wurdest abgemeldet, weil an diesem gemeinsam genutzten Arbeitsplatz eine Weile niemand gearbeitet hat.",
      idleCleanupFailed:
        "Deine Daten in diesem Browser konnten nicht vollständig entfernt werden. Versuche es erneut, bevor du den Arbeitsplatz verlässt.",
      sharedWorkstationHint:
        "Das ist ein gemeinsam genutzter Arbeitsplatz: Er merkt sich nichts von deiner Anmeldung und meldet dich nach einer Weile ohne Eingabe ab.",
      restoreLoginTitle: "Lokale Login-Accounts sind deaktiviert",
      restoreLoginConfirmation:
        "Zugriff für alle lokalen Login-Accounts wieder erlauben, um die Administration wiederherzustellen. Die Sichtbarkeit im Login bleibt unverändert.",
      adminToken: "Admin-Token",
      guest: "Gast",
      token: "Token",
      emailExample: "du@example.org",
      adminTokenDescription: "Verwende den für diese Instanz eingerichteten Notfall-Token.",
      completeEmailSignIn: "Anmeldung per E-Mail abschließen",
      verifyingEmailLink: "Der Anmeldelink aus deiner E-\u2060Mail wird geprüft.",
      signIn: "Anmelden",
      loginFailed: ({ status }) => `Anmeldung fehlgeschlagen (${status})`,
      signedOutWhileSigningIn: "Während der Anmeldung wurdest du überall abgemeldet. Melde dich erneut an.",
      passwordChangedSignInAgain:
        "Dein Passwort wurde geändert. Inzwischen wurdest du überall abgemeldet. Melde dich mit deinem neuen Passwort an.",
      requestFailed: "Die Anfrage ist fehlgeschlagen.",
      invalidToken: "Der Code ist ungültig oder abgelaufen.",
      loginCode: "Anmeldecode",
      termsPrefix: "Ich akzeptiere die",
      terms: "Nutzungsbedingungen",
      privacyJoin: "und die",
      privacy: "Datenschutzerklärung",
      verifying: "Code wird geprüft",
      verify: "Prüfen",
      emailAddress: "E-Mail-Adresse",
      emailOrUsername: "E-Mail oder Kürzel",
      emailOrUsernamePlaceholder: "eva oder eva@example.org",
      selfRegistrationEmailDescription:
        "Verwende deine E-\u2060Mail-\u2060Adresse oder dein Kürzel. Bei der ersten Anmeldung mit einer neuen E-\u2060Mail-\u2060Adresse wird automatisch ein Gastkonto erstellt.",
      existingEmailDescription: "Verwende die E-\u2060Mail-\u2060Adresse oder das Kürzel deines bestehenden Cloud-Kontos.",
      sendLoginLink: "Anmeldelink senden",
      selfRegistrationHint:
        "Neu bei Cloud? Gib deine E-\u2060Mail-\u2060Adresse ein. Bei der ersten Anmeldung wird automatisch ein Gastkonto erstellt.",
      existingAccountHint: "Neue Konten richtet die Administration ein.",
      passwordExpiredRedirect: "Dein Passwort ist abgelaufen. Du wirst weitergeleitet…",
      freeIpaBanner: ({ appName }) => `Melde dich mit deinem FreeIPA-Benutzernamen und Passwort bei ${appName} an.`,
      thisApp: "dieser App",
      usernameOrEmail: "Benutzername oder E-Mail-Adresse",
      usernamePlaceholder: "z. B. eva oder eva@example.org",
      password: "Passwort",
      passwordDescription: "Verwende das Passwort deines Organisationskontos.",
      resetPassword: "Passwort zurücksetzen",
      passkeysUnsupported: "Dieser Browser unterstützt keine Passkeys.",
      passkeyStartFailed: "Die Anmeldung mit Passkey konnte nicht gestartet werden.",
      passkeyLoginFailed: "Die Anmeldung mit Passkey ist fehlgeschlagen.",
      passwordsDoNotMatch: "Die Passwörter stimmen nicht überein.",
      passwordChangeFailed: "Das Passwort konnte nicht geändert werden.",
      username: "Benutzername",
      organizationUsernameDescription: "Verwende deinen Kurznamen in der Organisation, zum Beispiel deine FreeIPA-UID.",
      usernameShortPlaceholder: "z. B. eva",
      currentPassword: "Aktuelles Passwort",
      currentPasswordDescription: "Gib das vorläufige oder abgelaufene Passwort ein, mit dem du diesen Vorgang begonnen hast.",
      setPassword: "Passwort festlegen",
      setNewPassword: "Neues Passwort festlegen",
      expiredPasswordDescription: "Dein aktuelles Passwort ist abgelaufen oder vorläufig. Lege ein neues Passwort fest, um fortzufahren.",
      secure: "Sicher",
      resetFailed: "Das Passwort konnte nicht zurückgesetzt werden.",
      requestNewResetLink: "Neuen Link anfordern",
      passwordChangedSignOutFailed: "Passwort geändert. Das Abmelden der anderen Anmeldungen hat nicht geklappt.",
      signOutOthersRetryHint:
        "Andere Browser, die Cloud-App, die Kommandozeile und Apps sind vielleicht noch angemeldet. Versuch es erneut, bevor du weitermachst.",
      signingOutOthers: "Wird abgemeldet",
      tryAgain: "Erneut versuchen",
      continueWithoutSignOut: "Trotzdem weiter",
      resetRequestFailed: "Das Zurücksetzen des Passworts konnte nicht angefordert werden.",
      organizationEmailDescription: "Verwende die E-\u2060Mail-\u2060Adresse deines Organisationskontos.",
      sendResetLink: "Link zum Zurücksetzen senden",
      resetYourPassword: "Passwort zurücksetzen",
      resetLinkDescription: "Dieser Link ändert nur dein Passwort. Du wirst erst angemeldet, wenn die Änderung erfolgreich war.",
      resetRequestDescription:
        "Wir senden einen kurzzeitig gültigen Link, wenn die E-\u2060Mail-\u2060Adresse zu einem berechtigten Organisationskonto gehört.",
      signedOut: "Du bist abgemeldet.",
      or: "oder",
      accountKind: "Kontoart",
      withPasskey: "Mit Passkey",
      waitingForPasskey: "Warte auf Passkey …",
      passkeyLede: "Bestätige im Fenster deines Browsers mit deinem Passkey.",
      withApp: "Mit der App",
      signInHelp: "Hilfe bei der Anmeldung",
      forgotPassword: "Passwort vergessen?",
      checkInbox: "Schau in dein Postfach",
      linkSentLede: ({ address }: { address: string }) =>
        `Wenn sich ${address} per E-\u2060Mail anmelden kann, ist jetzt eine E-\u2060Mail mit Link und Code unterwegs. Beides gilt wenige Minuten.`,
      codeFromEmail: "Oder gib den Code aus der E-\u2060Mail ein",
      noMailHint: "Kommt nichts an? Prüfe den Spam-Ordner oder frag die Administration.",
      otherAddress: "Andere Adresse eingeben",
      backToSignInLink: "Zurück zur Anmeldung",
      adminTokenHint: "Nur für Notfälle, wenn keine andere Anmeldung geht.",
      readingMinutes: ({ minutes }: { minutes: number }) => (minutes === 1 ? "Etwa 1 Minute" : `Etwa ${minutes} Minuten`),
      readingMinutesAfter: ({ minutes }) => (minutes === 1 ? "etwa 1 Minute" : `etwa ${minutes} Minuten`),
      resetSentLede: ({ address }: { address: string }) =>
        `Wenn das Passwort für ${address} zurückgesetzt werden kann, ist jetzt ein Link unterwegs. Er gilt 15 Minuten.`,
      noResetMailHint: "Kommt keine Nachricht an? Prüfe den Spam-Ordner oder wende dich an die Administration.",
      resendResetLink: "Link erneut senden",
      invalidCredentials: "Benutzername oder Passwort stimmt nicht.",
      accountNotReady: "Dein Konto ist noch nicht verfügbar. Versuche es in ein paar Minuten noch einmal.",
      accountUnknown: "Zu diesem Namen gibt es kein Konto.",
      accountDisabled: "Mit dieser Kontoart kannst du dich hier nicht anmelden. Frag die Administration.",
      accountExpired: "Dein Konto ist abgelaufen. Frag die Administration.",
      accountLocked: "Dein Konto ist gesperrt. Frag die Administration.",
      accountOutOfScope: "Dein Konto darf sich bei dieser Cloud nicht anmelden. Frag die Administration.",
      directoryUnavailable: "Das Kontoverzeichnis ist gerade nicht erreichbar. Versuche es gleich noch einmal.",
    },
  },
});

type AuthText = ReturnType<typeof authMessages.resolve>["t"];

/**
 * The words for why a sign-in failed, from the stable reason the server sends as `code` (such as
 * `invalid_credentials`), in the page's language; undefined for a reason without words of its own.
 */
export const signInFailure = (t: AuthText, code: string | undefined): string | undefined =>
  code === "invalid_credentials"
    ? t.invalidCredentials
    : code === "user_not_synced"
      ? t.accountNotReady
      : code === "user_not_found"
        ? t.accountUnknown
        : code === "category_disabled"
          ? t.accountDisabled
          : code === "account_expired"
            ? t.accountExpired
            : code === "account_locked"
              ? t.accountLocked
              : code === "account_out_of_scope"
                ? t.accountOutOfScope
                : code === "sync_unavailable"
                  ? t.directoryUnavailable
                  : undefined;
