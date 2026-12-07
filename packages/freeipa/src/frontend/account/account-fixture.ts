import type { LinuxIdentity } from "../../backend/accounts/snapshot";
import type { OwnAccount } from "../../backend/me";

/** The day the account tests read as today; the pages take it from the server's clock. */
export const TODAY = new Date("2026-12-07T10:00:00.000Z");

/** An invented FreeIPA account as the account page reads it, with the mockup's three keys. */
export const GRACE: OwnAccount = {
  handle: "ghopper",
  email: "grace.hopper@example.test",
  displayName: "Grace Hopper",
  phone: "+49 30 5550 1284",
  mobile: "+49 170 5550 412",
  employeeType: "Angestellt",
  address: { street: "Lindenallee 12", postalCode: "10115", city: "Berlin", state: "Berlin" },
  sshKeys: [
    {
      key: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGraceThinkpadKey000000000000000000000000000 grace@thinkpad",
      fingerprint: "SHA256:4mT0vYz9QeJ1sW8kP2rLxN6aH3dF7gC5bU0iO9yE1qA grace@thinkpad (ssh-ed25519)",
    },
    {
      key: "ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAACAQCdY+Tv0sqWIsTlArcCItzR/H7V5Aa1UhW0FwofVrPIsh8IjOhkNU6Nbiy4zzeqqHaCHWdlTtc3nOo0Ukzg8l0/LJdliWKEsEGguQH059+vhkigIt7izourhrDCcL7xkx6R2vqwhACEtrmCU0rAnXP/wOhVCEsgDlOWwUQFVZSNzMTGipi0SzfKgITU3d7WFvRtUTkPbY35SdJFUGThTYqaZunRSa+mdp6AXGmbIX4pU8niV2TVNlioSJ3NDdyHRXdRKX4eIUkt/aFfrbmRl1z7NGN5doIv6LKXG8/5B2EZm88t82vI/d4yFn2KmiMPj5228I1gvTF2TxkqXB9ATiaDBGf8xR8NPPoFb4mNSZuI1rRAAp7MfK5I/NCoPJfBfN4iI5PN9N8CHhSpwqUh2xtOSAHaNxLMaRmiC1EIXuBohM9i8AHhLU5Y0Gg08YSDqMMwA055WlNAcQyXkD/AFwaGWhMTbZ/KnqxQuACvHB0jx4ACblE6h4QeyEirICgShpjdT4hSLWETOPPl4ZCsPiR3Hb5UK35YLCDes0E+ZUELLgmEqZ+KYJaMqg/Poyx5hKXsZA0ZeqX7/vEgcEKah69NKnx5ujd6N4TGtNE2vEKYn8ciAiwWevVglGKyrqeQr1sRJuuNNegESxpzIxJxhNKnma9+BkIwEP0UQCgjmKTMdQ== grace@build-runner",
      fingerprint: "SHA256:J/lHWszPySwB953S339hyf2E5y+CHuX4LMQzA0veQTY grace@build-runner (ssh-rsa)",
    },
    {
      key: "sk-ssh-ed25519@openssh.com AAAAGnNrLXNzaC1lZDI1NTE5QG9wZW5zc2guY29tGraceYubikey yubikey-5c",
      fingerprint: "SHA256:Zr6bQ1nX8vM3kT5wH9jL2pC7dS0fA4gE6uY1iR8oN2c yubikey-5c (sk-ssh-ed25519@openssh.com)",
    },
  ],
  linux: { uidNumber: 1_284_400_012, gidNumber: 1_284_400_012, home: "/home/ghopper", shell: "/bin/bash" },
  expiresAt: "2027-03-31T23:59:59.000Z",
  passwordExpiresAt: "2027-02-14T09:00:00.000Z",
  extend: "allowed",
};

/** The same account five days before it ends. */
export const GRACE_SOON: OwnAccount = { ...GRACE, expiresAt: "2026-12-12T23:59:59.000Z" };

/** Invented Linux IDs for the administrators' list; one user is preserved, one has no IDs yet. */
export const IDENTITIES: LinuxIdentity[] = [
  {
    externalId: "e-1",
    handle: "aturing",
    uidNumber: 1_284_400_003,
    gidNumber: 1_284_400_003,
    home: "/home/aturing",
    shell: "/bin/zsh",
    preserved: false,
  },
  {
    externalId: "e-2",
    handle: "ghopper",
    uidNumber: 1_284_400_012,
    gidNumber: 1_284_400_012,
    home: "/home/ghopper",
    shell: "/bin/bash",
    preserved: false,
  },
  {
    externalId: "e-3",
    handle: "klovelace",
    uidNumber: 4_294_967_295,
    gidNumber: 3_000_000_000,
    home: "/home/klovelace",
    shell: "/bin/bash",
    preserved: true,
  },
  { externalId: "e-4", handle: "nobody-yet", uidNumber: null, gidNumber: null, home: null, shell: null, preserved: false },
];
