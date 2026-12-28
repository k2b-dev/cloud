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
  /** The entry that stays, by pair, where the person chose another than the first. */
  const [chosen, setChosen] = createSignal<Readonly<Record<string, string>>>({});

  const matches = query.create<string, ContactDuplicateMatch[]>({
    source: () => props.bookId,
    // the dialog mounts when the person opens it: nothing of it is in the page's first picture
    enabled: () => true,
    load: async (bookId, { abortSignal }) => {
      const response = await apiClient.books[":bookId"].contacts.duplicates.$get({ param: { bookId } }, { init: { signal: abortSignal } });
      if (!response.ok) throw new Error(await readErrorMessage(response, t().inspectDuplicatesFailed));
      return await response.json();
    },
  });
  const open = createMemo(() => (matches.data() ?? []).filter((match) => !kept().has(pairKey(match))));
  const pair = () => open()[0];
  const listed = createMemo(() => new Set((matches.data() ?? []).map(pairKey)));
  /**
   * Whether `key` was merged. The list decides it, each time it is read: a pair that was sent and is no longer in it was
   * merged, however the request itself ended.
   */
  const merged = (key: string | undefined) => key !== undefined && sent().has(key) && !listed().has(key);
  /** The pairs decided so far; a merged one counts once the list has been read without it, together with the next pair. */
  const done = createMemo(() => new Set([...kept(), ...[...sent()].filter(merged)]).size);
  /** Why the last merge failed, until a read shows that it did not. */
  const problem = () => (merged(last()) ? undefined : error());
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
      if (!response || maybeDone) {
        setSent(new Set([...sent(), key]));
        await matches.refresh();
        if (merged(key)) return;
        throw new Error(response && answered ? await readErrorMessage(response, t().mergeContactsFailed) : t().mergeUnclear);
      }
      if (response.status === 409) throw new Error(t().contactsChangedMeanwhile);
      // one of them is gone: after a try that may have worked, that was this merge
      const before = response.status === 404 && sent().has(key);
      if (!response.ok && !before) throw new Error(await readErrorMessage(response, t().mergeContactsFailed));
      setSent(new Set([...sent(), key]));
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
  const gate = createQuestionGate(question);
  const focusPair = () => {
    const match = pair();
    const choices = match ? document.querySelectorAll<HTMLInputElement>(`input[name="keep-${pairKey(match)}"]`) : [];
    [...choices].find((choice) => choice.checked)?.focus();
  };
  // The focus goes to the new question, never on to a button that decides it: a key pressed again does nothing there, and
  // a screen reader reads the new pair.
  createEffect(on(question, focusPair));
  /** Answers with a press that counts. One that came too early leaves the focus on the pair, where the next one starts. */
  const answer = (event: MouseEvent, decide: () => void) => {
    if (gate.accepts(event) && !finished()) decide();
    else focusPair();
  };
  // The page says that contacts were merged, as this dialog is gone then. It waits for the gate as well, so a press meant
  // for the last pair does not reach what lies below.
  createEffect(() => {
    if (finished() && gate.ready()) props.close(outcome());
  });

  const keepBoth = (match: ContactDuplicateMatch) => {
    setError(undefined);
    // a merge that is still open says so when it turns out to be done, also below a later pair
    if (merged(last())) setLast(undefined);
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
  /** Every pair this dialog has asked about or will ask about, as the server last sent it. */
  const pairs = createMemo<ReadonlyMap<string, ContactDuplicateMatch>>(
    (seen) => new Map([...seen, ...(matches.data() ?? []).map((match) => [pairKey(match), match] as const)]),
    new Map(),
  );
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
