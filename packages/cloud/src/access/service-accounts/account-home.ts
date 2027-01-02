import type { ConfirmOptions } from "@k2b/ui/v2";
import type { Component } from "solid-js";
import type { ProfilePictureState } from "../../account/ProfilePictureDialog";
import type { SaveServiceAccountAvatar } from "../../contracts/profile";
import { type Account, ServiceAccountError } from "./api";
import type { ValidityChoice } from "./KeyParts";
import type { ServiceAccountWords } from "./messages";

/** A service account in the list and the dialog, wherever it lives. */
export type HomeAccount = Pick<Account, "id" | "name" | "avatarHash" | "status" | "key"> & {
  /** What it may do, in the values of its home. Null when somebody took its access away elsewhere. */
  access: string | null;
  /** An app or Cloud looks after it, so a person only reads it. */
  managedBy?: Account["managedBy"];
};

/** What a person had entered when they left to sign in again. */
export type AccountDraft = {
  /** The account that gets a new key. Null for an account that does not exist yet. */
  accountId: string | null;
  /** Null when they left the name of the account alone. */
  name: string | null;
  access: string | null;
  withKey: boolean;
  /** The choice and the day, never the moment: that is counted when the request goes out. */
  wanted: { validity: ValidityChoice | null; endless: boolean; day?: string };
  picture?: ProfilePictureState;
};

type Changed = { account: HomeAccount; key: { id: string; token: string } };

/**
 * Where service accounts live: at an object of an application, or in the account of a person. The dialog does the same in
 * both. Its home knows the requests, the words and what access means there. A request throws when it is refused.
 */
export type AccountHome = {
  readonly t: ServiceAccountWords;
  readonly locale: string;
  /** The time that an end is counted from and that "today" means. */
  now: () => Date;
  /** The person's time zone. The browser's own without it. */
  timeZone?: string;
  /** Whether anybody can create and replace keys here. */
  makesKeys: boolean;
  /** The access that a new account starts with. */
  firstAccess: string | null;
  /** What has to work before a change is sent. When it fails, nothing was changed. */
  prepare?: () => Promise<unknown>;
  /** One page of the accounts that live here, as large as the server allows. */
  page: (page: number) => Promise<{ items: readonly HomeAccount[]; pagination: { has_next: boolean } }>;
  create: (account: {
    name: string;
    access: string;
    key: { expiresAt: string | null } | null;
    picture: SaveServiceAccountAvatar | undefined;
  }) => Promise<{ account: HomeAccount; key: { id: string; token: string } | null }>;
  save: (id: string, change: { name?: string; access?: string }) => Promise<unknown>;
  createKey: (id: string, key: { expiresAt: string | null }) => Promise<Changed>;
  /** Without `expiresAt` the new key ends when the old one would have. */
  replaceKey: (id: string, keyId: string, key: { expiresAt?: string | null }) => Promise<Changed>;
  deleteKey: (id: string, keyId: string) => Promise<HomeAccount>;
  remove: (id: string) => Promise<unknown>;
  picture: (id: string) => {
    load: () => Promise<ProfilePictureState>;
    save: (picture: SaveServiceAccountAvatar) => Promise<ProfilePictureState>;
    deletePhoto: () => Promise<ProfilePictureState>;
  };
  /** The access in the form: a choice, or what it is where nobody can change it. */
  AccessField: Component<{
    account: HomeAccount | null;
    value: string | null;
    disabled: boolean;
    onChange: (value: string | null) => void;
  }>;
  /** How a change by the account will look in a history. */
  Preview: Component<{ name: string; image: string | undefined; access: string | null }>;
  /** What comes next for an account that was just created. */
  Ready: Component<{ access: string | null; withKey: boolean }>;
  /** An account that nobody changes here. */
  ReadOnly?: Component<{ account: HomeAccount }>;
  /** What a new key opens, for an access whose name alone does not say it clearly enough. */
  keyOpens?: (access: string | null) => string | undefined;
  /**
   * For a home whose server wants a sign-in from a short time ago: asks, and leaves with what was entered. When the person
   * stays on the page, `leave` answers what they read there: what they do next, or why it failed.
   */
  signInAgain?: { question: () => ConfirmOptions; leave: (draft: AccountDraft) => { words: string; failed: boolean } | undefined };
};

/**
 * One account as the server has it now, for a list whose rows do not show it: it can stand on a page that was not read. Null
 * when it is gone. Throws when that cannot be told, and the rows stay as they are.
 */
export const readAccount = async (home: AccountHome, id: string): Promise<HomeAccount | null> => {
  const find = async () => {
    for (let page = 1; ; page++) {
      const { items, pagination } = await home.page(page);
      const found = items.find((account) => account.id === id);
      if (found || !pagination.has_next) return found;
    }
  };
  const isGone = () =>
    home
      .picture(id)
      .load()
      .then(
        () => false,
        (cause) => {
          if (cause instanceof ServiceAccountError && cause.status === 404) return true;
          throw cause;
        },
      );
  const found = await find();
  if (found) return found;
  if (await isGone()) return null;
  // Somebody deleted another account between two pages, and this one moved to a page that was read before.
  const moved = await find();
  if (!moved) throw new Error("The account is on no page of the list");
  return moved;
};
