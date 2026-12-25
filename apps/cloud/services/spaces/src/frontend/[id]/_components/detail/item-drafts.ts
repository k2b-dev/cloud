import { userStoragePrefix } from "@k2b/cloud/browser/user-storage";
import { z } from "zod";

const LeftTextSchema = z.object({
  spaceId: z.string(),
  itemId: z.string(),
  itemTitle: z.string(),
  /** The text as the person left it, and the one it was to replace. A description can be empty. */
  text: z.string().nullable(),
  base: z.string().nullable(),
});
/** A text of an item without an answer from the server that it is saved. */
export type LeftText = z.infer<typeof LeftTextSchema>;
const KeptTextSchema = LeftTextSchema.extend({
  /** When the page sent it or was about to, by the clock of this device; `null` when the server surely does not have it. */
  sentAt: z.number().nullable(),
  /** What stood there before `base` while the saves of this page were still on their way. */
  earlier: z.array(z.string().nullable()),
});
export type KeptText = z.infer<typeof KeptTextSchema>;

/** Saves of this page that wait for their answer. The component that sent one reports it, also after it closed. */
const sending = new Set<string>();

/**
 * The unsaved texts of a Space's items while its page is open, by `<field>:<id>`; `base:<field>:<id>` holds the text a
 * change started from. A text that was sent also waits in this browser until the server says that it is saved: when the
 * page is gone before the answer, or the save was refused, the next Space page finds it (`useLeftTexts`). Signing out
 * removes it.
 */
export class ItemDrafts extends Map<string, string> {
  readonly #prefix: string;
  readonly #spaceId: string;

  constructor(userId: string, spaceId: string) {
    super();
    this.#prefix = `${userStoragePrefix(userId)}spaces:text:`;
    this.#spaceId = spaceId;
  }

  /**
   * Keeps a text beyond this page; without `sentAt` it is one the server surely does not have. A browser that stores
   * nothing keeps it for the page only.
   */
  keep(key: string, { itemId, itemTitle, text, base }: Omit<LeftText, "spaceId">, sentAt: number | null = null): void {
    const last = this.#read(key);
    const running = last && last.sentAt !== null && last.text !== text;
    const earlier = running ? [...last.earlier, last.base, last.text] : (last?.earlier ?? []);
    const kept: KeptText = { spaceId: this.#spaceId, itemId, itemTitle, text, base, sentAt, earlier };
    try {
      localStorage.setItem(this.#prefix + key, JSON.stringify(kept));
    } catch {}
  }

  /** The server has this text, or nobody waits for it any more. A newer one stays. */
  settled(key: string, text: string | null): void {
    if (this.#read(key)?.text === text) this.#remove(key);
    if (this.get(key) !== (text ?? "")) return;
    this.delete(key);
    this.delete(`base:${key}`);
  }

  /** Sends a text. It stays kept when the server refuses it, or when no answer reaches this page. */
  async send<Answer extends { ok: boolean }>(
    key: string,
    text: Omit<LeftText, "spaceId">,
    request: () => Promise<Answer>,
  ): Promise<Answer> {
    this.keep(key, text, Date.now());
    sending.add(key);
    try {
      const answer = await request();
      if (this.#read(key)?.text === text.text) {
        if (answer.ok) this.#remove(key);
        else this.keep(key, text);
      }
      return answer;
    } finally {
      sending.delete(key);
    }
  }

  /** What was discarded or saved here is not kept either. A text this page does not know stays for `useLeftTexts`. */
  override delete(key: string): boolean {
    if (this.has(key)) this.#remove(key);
    return super.delete(key);
  }

  /** The texts that a page before this one left without an answer. */
  left(): [key: string, text: KeptText][] {
    try {
      return Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index)).flatMap((name) => {
        const key = name?.startsWith(this.#prefix) ? name.slice(this.#prefix.length) : undefined;
        const text = key === undefined || sending.has(key) ? undefined : this.#read(key);
        return key !== undefined && text ? [[key, text]] : [];
      });
    } catch {
      return [];
    }
  }

  /** The browser brought this page back after it was left: the saves it waited for have ended without it. */
  static restored(): void {
    sending.clear();
  }

  #read(key: string): KeptText | undefined {
    try {
      return KeptTextSchema.safeParse(JSON.parse(localStorage.getItem(this.#prefix + key) ?? "null")).data;
    } catch {
      return undefined;
    }
  }

  #remove(key: string): void {
    try {
      localStorage.removeItem(this.#prefix + key);
    } catch {}
  }
}
