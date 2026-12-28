import { clipboard } from "@k2b/stdlib/browser";
import { mutation } from "@k2b/stdlib/solid";
import { Button, Check, Choice, Code, Dialog, Facts, Notice, Picture, Text, useToast } from "@k2b/ui/v2";
import { createSignal, Show } from "solid-js";
import { apiClient } from "../../api/client";
import { webcalUrl } from "../_components/venue-workspace/calendar-subscription";
import { readError } from "../_components/venue-workspace/utils";
import { buildPublicVenueUrl, VENUE_PUBLIC_REFRESH_SECONDS, type VenuePublicDisplayHeight } from "../public-runtime";
import { useVenueWords } from "./messages";

/** The person's own calendar link: open it in a calendar app, copy it, or renew it so the old one stops working. */
export function CalendarSubscriptionDialog(props: { open: boolean; url: string; onRenewed: (url: string) => void; close: () => void }) {
  const { t } = useVenueWords();
  const toast = useToast();
  const renewal = mutation.create({
    mutation: async (_: void, { abortSignal }) => {
      const response = await apiClient.calendar.my.renew.$post({}, { init: { signal: abortSignal } });
      if (!response.ok) throw new Error(await readError(response, t().renewCalendarLinkFailed));
      props.onRenewed((await response.json()).href);
      toast(t().calendarLinkRenewed, { status: "ok" });
    },
  });
  const renew = async () => {
    const agreed = await Dialog.confirm({
      title: t().renewCalendarLink,
      description: t().renewCalendarLinkQuestion,
      confirm: t().renewLink,
      danger: true,
      cancel: t().cancel,
    });
    if (!agreed) return;
    await renewal.mutate();
  };
  return (
    <Dialog
      title={t().subscribeCalendar}
      open={props.open}
      onOpenChange={(open) => {
        if (!open && !renewal.loading()) props.close();
      }}
      foot={
        <>
          <Button mutation={renewal} failed={(error) => error.message} action={renew}>
            {t().renewLink}
          </Button>
          <Button variant="primary" icon="calendar-plus" href={webcalUrl(props.url)}>
            {t().openInCalendarApp}
          </Button>
        </>
      }
    >
      <Text>{t().subscribeCalendarDescription}</Text>
      <Facts items={[{ label: t().calendarLink, value: props.url, mono: true, copy: props.url }]} />
      <Notice tone="warn" icon="lock">
        {t().calendarLinkPersonal}
      </Notice>
    </Dialog>
  );
}

/** The public page's link for staff: the page guests read and scroll or the display for a monitor, live or not. */
export function PublicLinkDialog(props: { open: boolean; venueId: string; publicEnabled: boolean; close: () => void }) {
  const { t } = useVenueWords();
  const toast = useToast();
  const [height, setHeight] = createSignal<VenuePublicDisplayHeight>("scroll");
  const [refresh, setRefresh] = createSignal(false);
  const link = () => buildPublicVenueUrl(window.location.origin, props.venueId, { height: height(), refresh: refresh() });
  const copy = () =>
    void clipboard.copy(link()).then(
      () => toast(t().publicPageLinkCopied, { status: "ok" }),
      () => toast(t().copyPublicPageFailed, { status: "bad" }),
    );
  return (
    <Dialog
      title={t().publicPage}
      wide
      open={props.open}
      onOpenChange={(open) => {
        if (!open) props.close();
      }}
      foot={
        <>
          <Button icon="copy" onClick={copy}>
            {t().copyLink}
          </Button>
          <Button
            variant="primary"
            icon="external-link"
            onClick={() => {
              window.open(link(), "_blank", "noopener,noreferrer");
              props.close();
            }}
          >
            {t().openPage}
          </Button>
        </>
      }
    >
      <Show when={!props.publicEnabled}>
        <Notice tone="note" icon="world-off">
          {t().publicPageOffForStaff}
        </Notice>
      </Show>
      <Choice
        name="layout"
        label={t().pageLayout}
        cards
        options={[
          { value: "scroll", label: t().scrollablePage, meta: t().scrollablePageDescription, picture: <Picture.Phone /> },
          { value: "full", label: t().fullDisplay, meta: t().fullDisplayFits, picture: <Picture.Monitor /> },
        ]}
        value={height()}
        onChange={(value) => {
          const next = value === "full" ? "full" : "scroll";
          setHeight(next);
          if (next === "full") setRefresh(true);
        }}
      />
      <Check
        switch
        label={t().autoRefresh}
        description={t().autoRefreshDescription({ seconds: VENUE_PUBLIC_REFRESH_SECONDS })}
        checked={refresh()}
        onChange={setRefresh}
      />
      <Code label={t().pageAddress} copy={false}>
        {link()}
      </Code>
    </Dialog>
  );
}
