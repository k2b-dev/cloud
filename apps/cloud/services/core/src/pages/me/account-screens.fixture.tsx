import type { NotificationQuietSettings, ServiceAccountCredential, WebAuthnPasskey } from "@k2b/cloud/contracts";
import type { AccountUserView } from "./account-view";
import type { ProfileScreenProps } from "./ProfileScreen.island";
import type { SecurityScreenProps } from "./SecurityScreen.island";

// Frozen, invented sample data for the account screens: dates are fixed, ids are fixed, nobody real.
export const NOW = "2026-11-24T10:00:00.000Z";
export const USER_ID = "00000000-0000-4000-8000-000000000042";

export const userView: AccountUserView = {
  name: "Jonas Beispiel",
  uid: "jbeispiel",
  image: undefined,
};

export const passkeys: WebAuthnPasskey[] = [
  {
    id: "00000000-0000-4000-8000-000000000201",
    userId: USER_ID,
    name: "Arbeitslaptop",
    transports: ["internal"],
    deviceType: "multiDevice",
    backedUp: true,
    createdAt: "2026-09-01T08:00:00.000Z",
    lastUsedAt: "2026-11-24T08:00:00.000Z",
  },
];

export const apiKeys: ServiceAccountCredential[] = [
  {
    id: "00000000-0000-4000-8000-000000000101",
    serviceAccountId: "00000000-0000-4000-8000-000000000102",
    name: "Laptop-Skripte",
    kind: "api_token",
    status: "active",
    tokenPrefix: "cld_7f3a",
    scopes: [],
    expiresAt: "2026-12-31T00:00:00.000Z",
    lastUsedAt: NOW,
    createdBy: null,
    createdAt: "2026-10-01T09:00:00.000Z",
    revokedAt: null,
    revokedBy: null,
  } as ServiceAccountCredential,
];

/** A profile with 60 groups, so that the section of the groups starts far down. */
export const profileProps = (): ProfileScreenProps => ({
  user: userView,
  actionsUser: { provider: "local", uid: "jbeispiel", givenname: "Jonas", sn: "Beispiel", displayName: "Jonas Beispiel", ipa: null },
  appName: "Cloud",
  freeIpaEnabled: false,
  extendHint: false,
  expiry: null,
  extension: null,
  groups: Array.from({ length: 60 }, (_, index) => `arbeitskreis-${index + 1}`),
  freeIpa: null,
  limitedAccess: false,
  personal: ["Email", "First name", "Last name", "Account type"].map((label) => ({ label, value: "Jonas" })),
  contacts: [],
  screen: { timerSeconds: 120, theme: "system", platform: "other", sharedWorkstation: undefined },
  waiting: 0,
  requests: [],
  passkeys: 1,
  lastPasskey: null,
});

export const securityProps = (): SecurityScreenProps => ({
  userId: USER_ID,
  browsers: {
    rows: [
      { name: "Firefox on Linux", details: "This browser · Approximately Cologne, Germany", phone: false, current: true, isNew: false },
      ...Array.from({ length: 7 }, (_, index) => ({
        name: `Chrome on Windows ${index + 1}`,
        details: "Approximately Bonn, Germany",
        phone: false,
        current: false,
        isNew: index === 0,
      })),
    ],
    listed: true,
    attribution: null,
  },
  provider: "ipa",
  profile: "user",
  freeIpaEnabled: true,
  passkeys,
  devices: null,
  phones: null,
  apiKeys: {
    keys: apiKeys,
    openAiBaseUrl: "https://cloud.example.test/api/ai/openai/v1",
    mcpEndpoint: "https://cloud.example.test/api/mcp/v1",
    cloudUrl: "https://cloud.example.test",
    timeZone: "Europe/Berlin",
  },
  now: NOW,
  recent: [
    {
      id: "1",
      at: "2026-11-24T08:00:00.000Z",
      title: "Passkey verwendet",
      source: "Arbeitslaptop",
      time: "vor 2 Std.",
      icon: "fingerprint",
      outcome: null,
    },
  ],
  password: null,
});

/** Two phones of the mobile app, to remove one. */
export const phones: NonNullable<SecurityScreenProps["phones"]> = {
  devices: (["Pixel", "iPhone"] as const).map((name, index) => ({
    id: `00000000-0000-4000-8000-00000000020${index}`,
    name,
    platform: index ? "ios" : "android",
    createdAt: NOW,
    lastUsedAt: NOW,
    current: false,
  })),
  dateConfig: { timeZone: "Europe/Berlin", locale: "en", firstDayOfWeek: 1 },
  summary: "2 phones",
};

/** Do not disturb with no pause and quiet hours on weekday nights, in Berlin. */
export const quietSettings: NotificationQuietSettings = {
  doNotDisturbUntil: null,
  quietHours: { timeZone: "Europe/Berlin", periods: [{ days: [1, 2, 3, 4, 5], start: "22:00", end: "07:00" }] },
  state: { active: false, reason: null, until: null, nextStart: null },
};
