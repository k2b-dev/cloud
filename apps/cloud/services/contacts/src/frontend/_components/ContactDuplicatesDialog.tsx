import { mutation as mutations, query } from "@k2b/stdlib/solid";
import { Button, Choice, Dialog, Empty, Failed, Field, Illustration, Inline, Loading, openDialog, Text, useLocale } from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, type JSX, on, onCleanup, Show } from "solid-js";
import { apiClient } from "@/api/client";
import type { Contact, ContactDuplicateMatch } from "../../service";
import { resolveContactName } from "../../shared";
import { readErrorMessage, readFailedChange } from "./api";
import { detailMessages } from "./detail-messages";
import { createQuestionGate } from "./question-gate";

/** How many facts of an entry stand on its card. */
const CARD_FACTS = 4;

/** Everything that can tell an entry from its double, the most telling first. */
const contactFacts = (contact: Contact): string[] =>
  [
    ...contact.emails.map((entry) => entry.email),
    ...contact.phones.map((entry) => entry.phone),
    contact.companyName,
    contact.jobTitle,
    contact.department,
    ...contact.addresses.map((entry) => [entry.line1, [entry.postalCode, entry.city].filter(Boolean).join(" ")].filter(Boolean).join(", ")),
    ...contact.websites.map((entry) => entry.url),
    ...contact.tags.map((tag) => tag.name),
    contact.memo?.replace(/\s+/g, " ").slice(0, 60),
  ].flatMap((fact) => (fact?.trim() ? [fact.trim()] : []));

/** What stands on the card of `contact`: first what only this entry says, then what both say. */
export const cardFacts = (contact: Contact, other: Contact): string[] => {
  const same = new Set(contactFacts(other).map((fact) => fact.toLowerCase()));
  const facts = contactFacts(contact);
  const own = facts.filter((fact) => !same.has(fact.toLowerCase()));
  return [...own, ...facts.filter((fact) => same.has(fact.toLowerCase()))].slice(0, CARD_FACTS);
};

const pairKey = (match: ContactDuplicateMatch) => `${match.first.id}:${match.second.id}`;

/** What a merge hands over in any case, as far as the entry that stays lacks it. */
const lists = (contact: Contact): string[] => [
  ...contact.emails.map((entry) => entry.email.trim().toLowerCase()),
  ...contact.phones.map((entry) => entry.phone.replace(/[\s\p{Pd}/.()[\]]/gu, "").toLowerCase()),
  ...contact.websites.map((entry) => entry.url.trim()),
  ...contact.tags.map((tag) => tag.id),
];

/** What became of a merge without an answer, once its pair is no longer in the list. */
type Fate = "merged" | "not merged" | "unclear";

/**
 * Asks for both entries of `match`, as the list last had them. A pair also leaves the list when somebody else deletes or
 * changes one of the two. Only an entry that stayed and now has what the other one handed over proves a merge.
 */
const readFate = async (bookId: string, match: ContactDuplicateMatch, signal: AbortSignal): Promise<Fate> => {
  const [first, second] = await Promise.all(
    [match.first, match.second].map(async (listed) => {
      const read = apiClient.books[":bookId"].contacts[":contactId"]
        .$get({ param: { bookId, contactId: listed.id } }, { init: { signal } })
        .then(async (response) => {
          if (response.status === 404) return null;
          return response.ok ? await response.json() : undefined;
        });
      return { listed, now: await endedBy(signal, read).catch(() => undefined) };
    }),
  );
  if (!first || !second || first.now === undefined || second.now === undefined) return "unclear";
  if (first.now && second.now) return "not merged";
  const [left, gone] = first.now ? [first, second] : [second, first];
  if (!left.now) return "unclear";
  if (left.now.updatedAt === left.listed.updatedAt) return "not merged";
  const before = new Set(lists(left.listed));
  const now = new Set(lists(left.now));
  const handedOver = lists(gone.listed).filter((entry) => !before.has(entry));
  return handedOver.length > 0 && handedOver.every((entry) => now.has(entry)) ? "merged" : "unclear";
};

const LOST_ANSWER_READ_MS = 30_000;

/**
 * Ends the wait for `read` when `signal` does. WebKit can leave an aborted `fetch` neither answered nor failed, so the
 * time limit of a read has to end the wait itself.
 */
const endedBy = <T,>(signal: AbortSignal, read: Promise<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    const end = () => reject(signal.reason);
    signal.addEventListener("abort", end, { once: true });
    if (signal.aborted) end();
    void read.then(resolve, reject).finally(() => signal.removeEventListener("abort", end));
  });

/** What the review did to the book: merged contacts, or perhaps did, where the server gave no answer. */
type ReviewOutcome = "merged" | "unclear" | undefined;

/**
 * The possible duplicates of a book, one pair after the other: is this the same person, and which entry stays? What the
 * other one hands over stands below the cards. "Keep both" leaves the pair as it is and shows the next one.
 */
function DuplicateReviewDialog(props: { bookId: string; close: (outcome: ReviewOutcome) => void }): JSX.Element {
  const locale = useLocale();
  const t = () => detailMessages.resolve([locale()]).t;
  const [error, setError] = createSignal<string>();
  /** The pair the person last wanted to merge: `error` is about it. */
  const [last, setLast] = createSignal<string>();
  /** The server said that it merged a pair. */
  const [certain, setCertain] = createSignal(false);
  /** Pairs the person left as they are; they come back the next time the dialog opens. */
  const [kept, setKept] = createSignal<ReadonlySet<string>>(new Set());
  /** Pairs the server merged, and those it may have merged without an answer. */
  const [sent, setSent] = createSignal<ReadonlySet<string>>(new Set());
  const [fates, setFates] = createSignal<ReadonlyMap<string, Fate>>(new Map());
  /** The entry that stays, by pair, where the person chose another than the first. */
  const [chosen, setChosen] = createSignal<Readonly<Record<string, string>>>({});

  /** Whether the list was read. While the dialog reads it again, it is busy and cannot be closed. */
  let readOnce = false;
  const matches = query.create<string, ContactDuplicateMatch[]>({
    source: () => props.bookId,
    // the dialog mounts when the person opens it: nothing of it is in the page's first picture
    enabled: () => true,
    load: async (bookId, { abortSignal }) => {
      // Every read after the first one keeps the dialog busy, also after a merge that was refused, so it ends by itself:
      // "Retry reload". The first read may take as long as a large book needs.
      const signal = readOnce ? AbortSignal.any([abortSignal, AbortSignal.timeout(LOST_ANSWER_READ_MS)]) : abortSignal;
      const request = apiClient.books[":bookId"].contacts.duplicates
        .$get({ param: { bookId } }, { init: { signal } })
        .then(async (response) => {
          if (!response.ok) throw new Error(await readErrorMessage(response, t().inspectDuplicatesFailed));
          return response.json();
        });
      const list = await endedBy(signal, request);
      // what became of the pairs that were sent and are gone comes together with the list that says they are gone
      const still = new Set(list.map(pairKey));
      const gone = [...sent()].filter((key) => !still.has(key) && fates().get(key) !== "merged");
      const read = await Promise.all(gone.map(async (key) => [key, await readFate(bookId, pairs().get(key)!, signal)] as const));
      if (read.length > 0 && !abortSignal.aborted) setFates(new Map([...fates(), ...read]));
      readOnce = true;
      return list;
    },
  });
  /** Every pair this dialog has asked about or will ask about, as the server last sent it. */
  const pairs = createMemo<ReadonlyMap<string, ContactDuplicateMatch>>(
    (seen) => new Map([...seen, ...(matches.data() ?? []).map((match) => [pairKey(match), match] as const)]),
    new Map(),
  );
  const open = createMemo(() => (matches.data() ?? []).filter((match) => !kept().has(pairKey(match))));
  const pair = () => open()[0];
  const listed = createMemo(() => new Set((matches.data() ?? []).map(pairKey)));
  /** Whether `key` was sent and is no longer in the list, however the request itself ended. */
  const left = (key: string | undefined): key is string => key !== undefined && sent().has(key) && !listed().has(key);
  const merged = (key: string | undefined) => left(key) && fates().get(key) === "merged";
  /** The pairs decided so far; a merged one counts once the list has been read without it, together with the next pair. */
  const done = createMemo(() => new Set([...kept(), ...[...sent()].filter(merged)]).size);
  /** Why the last merge failed, until its pair leaves the list: then what became of it. */
  const problem = () => {
    const key = last();
    if (!left(key) || kept().has(key)) return error();
    const fate = fates().get(key);
    return fate === "merged" ? undefined : fate === "not merged" ? t().mergeOvertaken : t().mergeUnclear;
  };
  const outcome = (): ReviewOutcome => (certain() || [...sent()].some(merged) ? "merged" : sent().size > 0 ? "unclear" : undefined);
  const stays = (match: ContactDuplicateMatch) => (chosen()[pairKey(match)] === match.second.id ? match.second : match.first);

  /** A read after the first one failed: its pairs may be out of date, so nothing is asked until a read works. */
  const reloadFailed = () => matches.data() !== undefined && Boolean(matches.error());
  const merge = mutations.create<
    void,
    { match: ContactDuplicateMatch; keepId: string; removeId: string; keepUpdatedAt: string; removeUpdatedAt: string }
  >({
    mutation: async ({ match, ...json }, { abortSignal }) => {
      const bookId = props.bookId;
      const response = await apiClient.books[":bookId"].contacts.duplicates.merge
        .$post({ param: { bookId }, json }, { init: { signal: abortSignal } })
        .catch(() => undefined);
      const { maybeDone, answered } = await readFailedChange(response);
      if (abortSignal.aborted) return;
      const key = pairKey(match);
      // one of them is gone: after a try that may have worked, that can have been this merge
      const gone = response?.status === 404 && sent().has(key);
      if (!response || maybeDone || gone) {
        setSent(new Set([...sent(), key]));
        await matches.refresh();
        if (merged(key)) return;
        throw new Error(response && answered && !gone ? await readErrorMessage(response, t().mergeContactsFailed) : t().mergeUnclear);
      }
      if (response.status === 409) throw new Error(t().contactsChangedMeanwhile);
      if (!response.ok) throw new Error(await readErrorMessage(response, t().mergeContactsFailed));
      setSent(new Set([...sent(), key]));
      setFates(new Map([...fates(), [key, "merged"]]));
      setCertain(true);
      await matches.refresh();
    },
    onError: async (failure) => {
      setError(failure.message);
      // the entries as they are now, so the person decides about what the server has
      await matches.refresh();
    },
  });
  onCleanup(() => merge.abort());
  const busy = () => merge.loading() || matches.refreshing();

  /** After the last pair there is nothing left to ask. */
  const finished = () => done() > 0 && !pair() && !busy() && !reloadFailed() && !problem();
  // what stands on the screen: the last pair stays until the dialog closes, also while its merge comes to its end
  const shown = createMemo<ContactDuplicateMatch | undefined>((last) => pair() ?? (busy() || finished() ? last : undefined));
  // The buttons stay in place from one pair to the next, so a press that began on one must not decide the next. An entry
  // that was read again after a change asks anew, too.
  const question = createMemo(() => {
    const match = pair();
    return match ? [pairKey(match), match.first.updatedAt, match.second.updatedAt].join(" ") : "none";
  });
  const focusPair = () => {
    const match = pair();
    const choices = match ? document.querySelectorAll<HTMLInputElement>(`input[name="keep-${pairKey(match)}"]`) : [];
    [...choices].find((choice) => choice.checked)?.focus();
  };
  const gate = createQuestionGate(question, { busy, refused: focusPair });
  // The focus goes to the new question, never on to a button that decides it: a key pressed again does nothing there, and
  // a screen reader reads the new pair.
  createEffect(on(question, focusPair));
  // Every read makes the cards anew, also those of the same pair, and a read that failed or starts again takes the button
  // under the focus away. Only a focus that got lost that way comes back: whoever moved on to another button stays there.
  createEffect(
    on([matches.data, reloadFailed], () => {
      if (document.activeElement?.matches("body, :disabled")) focusPair();
    }),
  );
  /** Answers with a press that counts. */
  const answer = (event: MouseEvent, decide: () => void) => {
    if (gate.accepts(event) && !finished()) decide();
  };
  // The page says that contacts were merged, as this dialog is gone then. It waits for the gate as well, so a press meant
  // for the last pair does not reach what lies below.
  createEffect(() => {
    if (finished() && gate.ready()) props.close(outcome());
  });

  const keepBoth = (match: ContactDuplicateMatch) => {
    setError(undefined);
    // a merge that is still open says so when it turns out to be done, also below a later pair
    if (left(last())) setLast(undefined);
    setKept(new Set([...kept(), pairKey(match)]));
  };
  const mergePair = async (match: ContactDuplicateMatch) => {
    if (busy()) return;
    setError(undefined);
    setLast(pairKey(match));
    const keep = stays(match);
    const remove = keep === match.first ? match.second : match.first;
    await merge.mutate({
      match,
      keepId: keep.id,
      removeId: remove.id,
      keepUpdatedAt: keep.updatedAt,
      removeUpdatedAt: remove.updatedAt,
    });
  };

  const reasons = (match: ContactDuplicateMatch) => {
    const words = { email: t().reasonSameEmail, phone: t().reasonSamePhone, name: t().reasonSameName };
    const line = match.reasons.map((reason) => words[reason]).join(", ");
    return line.charAt(0).toLocaleUpperCase(locale()) + line.slice(1);
  };
  const day = (contact: Contact) => new Intl.DateTimeFormat(locale(), { dateStyle: "medium" }).format(new Date(contact.updatedAt));
  const option = (contact: Contact, other: Contact) => ({
    value: contact.id,
    label: resolveContactName(contact),
    mark: { icon: "user" },
    meta: [...cardFacts(contact, other), t().lastChanged({ date: day(contact) })].join(" · "),
  });
  // each of them keeps its room, that of the largest, so the buttons stay in place from one pair to the next
  const versions = createMemo(() =>
    Object.fromEntries(
      [...pairs().values()].map((match) => [
        pairKey(match),
        <Choice
          name={`keep-${pairKey(match)}`}
          label={t().whichEntryStays}
          cards
          value={stays(match).id}
          onChange={(id) => setChosen({ ...chosen(), [pairKey(match)]: id })}
          options={[option(match.first, match.second), option(match.second, match.first)]}
        />,
      ]),
    ),
  );
  const status = () => {
    if (reloadFailed())
      return (
        <Inline>
          <Text tone="bad">{problem() ?? (certain() ? t().mergedReloadFailed : t().inspectDuplicatesFailed)}</Text>
          <Button variant="text" onClick={() => void matches.refresh()}>
            {t().retryReload}
          </Button>
        </Inline>
      );
    if (problem()) return <Text tone="bad">{problem()}</Text>;
    return merged(last()) ? <Text type="meta">{t().contactsMerged}</Text> : undefined;
  };

  return (
    <Dialog
      title={t().samePerson}
      meta={
        shown()
          ? `${reasons(shown()!)} · ${t().pairOf({ current: done() + (pair() ? 1 : 0), total: done() + open().length })}`
          : t().reviewDuplicatesSubtitle
      }
      wide
      open
      // as before, only its buttons close it: nothing in it goes with a stray key or press
      dismissible="buttons"
      busy={busy()}
      onOpenChange={(next) => {
        if (!next) props.close(outcome());
      }}
      status={status()}
      foot={
        <Show
          when={shown()}
          fallback={
            // it can take the place of the buttons, after an error on the last pair
            <Button
              onClick={(event) => {
                if (problem() === undefined || gate.accepts(event)) props.close(outcome());
              }}
            >
              {t().close}
            </Button>
          }
        >
          {(match) => (
            <>
              {/* Neither is out of reach while it waits, for the pause or for a merge (`reason`, `busy`): the Tab key would
                  go on to the button that closes, and nobody would hear of a pointer that goes down there. */}
              <Button
                disabled={busy() || reloadFailed()}
                reason={busy() ? t().mergeRunning : undefined}
                onClick={(event) => answer(event, () => keepBoth(match()))}
              >
                {t().keepBoth}
              </Button>
              <Button
                variant="primary"
                icon="arrow-merge"
                busy={busy()}
                disabled={reloadFailed()}
                onClick={(event) => answer(event, () => void mergePair(match()))}
              >
                {t().merge}
              </Button>
            </>
          )}
        </Show>
      }
    >
      <Show when={!matches.loading()} fallback={<Loading rows={2} lines={2} />}>
        <Show
          when={!matches.error() || matches.data() !== undefined}
          fallback={<Failed text={t().couldNotCheckDuplicates} onRetry={() => void matches.refresh()} />}
        >
          <Show when={shown()} fallback={<Empty illustration={<Illustration name="done" />} text={t().noDuplicatesFound} />}>
            {(match) => (
              <>
                <Field.Swap shown={pairKey(match())} versions={versions()} />
                <Text weight="strong">{t().whatMergingDoes}</Text>
                <Text muted>{t().whatMergingDoesText}</Text>
              </>
            )}
          </Show>
        </Show>
      </Show>
    </Dialog>
  );
}

/** Opens the review of a book's duplicates; resolves to what it did, so the page reads its list again. */
export const openContactDuplicatesDialog = (bookId: string) =>
  openDialog<ReviewOutcome>((close) => <DuplicateReviewDialog bookId={bookId} close={close} />);
