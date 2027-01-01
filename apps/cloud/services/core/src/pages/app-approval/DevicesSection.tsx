import { AppDevicesPageSchema, type AppDeviceView } from "@k2b/cloud/contracts";
import { documentNavigate, replaceUrl } from "@k2b/ssr/nav";
import { dates } from "@k2b/stdlib";
import { mutation, query } from "@k2b/stdlib/solid";
import {
  Button,
  Dialog,
  Empty,
  Failed,
  Field,
  Illustration,
  Input,
  Loading,
  Menu,
  Row,
  Section,
  useLocale,
  useToast,
  VirtualList,
} from "@k2b/ui/v2";
import { createMemo, createSignal, onCleanup, onMount, Show } from "solid-js";
import type { z } from "zod";
import ApprovalNotice from "./ApprovalNotice";
import type { ApprovalAvailability } from "./availability";
import { approvalApi, approvalRequestOptions, checked, parsed } from "./client";
import ApprovalFeedback from "./FeedbackV2";
import { useInstallApp } from "./InstallApp";
import { appApprovalMessages } from "./messages";
import RevokeDevice, { findRemoval, type RevokeRequest, revokeStorageKey, SavedRevokeSchema } from "./RevokeDevice";

// Mirrors the server's readable minute after a device change expires.
const removalResultGraceMs = 60_000;
/** A paired device as a thing: the same mark as on the account's other pages (`me/kinds.ts`). */
const DEVICE_MARK = { icon: "device-mobile-check", color: "#2563eb" };

/** The page that pairs a device for the signed-in person. */
const PAIR_PAGE = "/me/security/pair";

/** The paired sign-in app devices of the signed-in person, as a section of the security page. */
export default function DevicesSection(props: {
  initial: z.infer<typeof AppDevicesPageSchema> | null | undefined;
  availability: ApprovalAvailability;
  admin?: boolean;
  pairing?: { userId: string; name: string; appOrigin: string };
}) {
  const locale = useLocale();
  const t = () => appApprovalMessages.resolve([locale()]).t;
  const toast = useToast();
  const install = useInstallApp(() => props.pairing?.appOrigin ?? "");
  const [readIntent, setReadIntent] = createSignal<"confirm" | "replace">("confirm");
  const [readRequested, setReadRequested] = createSignal(props.initial != null);
  const devices = query.createInfinite<true, z.infer<typeof AppDevicesPageSchema>, string>({
    source: () => true,
    enabled: readRequested,
    initial: props.initial ? { source: true, pages: [props.initial] } : undefined,
    loadPage: async (_, { cursor, abortSignal }) =>
      parsed(
        await approvalApi.manage.devices.$get({ query: { after: cursor } }, approvalRequestOptions(abortSignal)),
        AppDevicesPageSchema,
      ),
    getNextCursor: (page) => page.nextCursor,
  });
  const page = () =>
    devices.pages().length
      ? { items: devices.pages().flatMap((page) => page.items), nextCursor: devices.pages().at(-1)?.nextCursor }
      : undefined;
  const activeDevices = createMemo(() => page()?.items.filter((device) => !device.revokedAt) ?? []);
  const busy = () => devices.loading() || devices.refreshing() || devices.loadingMore() || renameMutation.loading();
  const [actionError, setError] = createSignal<unknown>();
  const readFailed = createMemo<boolean>((failed) => Boolean(devices.error()) || (devices.refreshing() && failed), false);
  const readError = createMemo<unknown>((error) => devices.error() ?? (readFailed() ? error : undefined));
  const error = () => actionError() ?? readError();
  const [editing, setEditing] = createSignal<string>();
  const [name, setName] = createSignal("");
  const [revoking, setRevoking] = createSignal<{ device: Pick<AppDeviceView, "id" | "name">; resume?: RevokeRequest }>();
  onMount(() => {
    // A revocation that was still waiting for approval continues after a reload of this tab.
    const userId = props.pairing?.userId;
    if (userId && props.availability === "configured") {
      try {
        const raw = window.sessionStorage.getItem(revokeStorageKey(userId));
        const saved = SavedRevokeSchema.safeParse(JSON.parse(raw || "null"));
        const forget = () => window.sessionStorage.removeItem(revokeStorageKey(userId));
        // A newer removal saves its own record meanwhile; a late lookup answer then leaves it alone.
        const unchanged = () => {
          try {
            return window.sessionStorage.getItem(revokeStorageKey(userId)) === raw;
          } catch {
            return false;
          }
        };
        if (!saved.success || Date.now() >= Date.parse(saved.data.expiresAt) + removalResultGraceMs) forget();
        else {
          const { changeId, ...unsure } = saved.data;
          const resume = (request: RevokeRequest) => setRevoking({ device: { id: request.deviceId, name: request.name }, resume: request });
          if (changeId) resume({ ...unsure, changeId });
          // The answer to the last send was lost: open the dialog only if Cloud holds a request of this session. A send
          // held up in Cloud may still commit after an empty lookup, so the record stays until it expires and the next
          // reload looks again.
          else {
            // A failed lookup keeps the record, says so, and tries again once the connection is back.
            const look = () =>
              void findRemoval(unsure).then(
                (found) => {
                  if (!unchanged()) return;
                  if (found) resume(found);
                },
                () => {
                  if (!unchanged()) return;
                  toast(t().revokeCheckToast, { status: "bad" });
                  window.addEventListener("online", look, { once: true });
                },
              );
            look();
          }
        }
      } catch {}
    }
  });
  onMount(() => {
    const url = new URL(window.location.href);
    const requestedUser = url.searchParams.get("pairDevice");
    if (!requestedUser) return;
    url.searchParams.delete("pairDevice");
    url.searchParams.delete("reauthenticate");
    replaceUrl(url.pathname + url.search + url.hash);
    if (props.availability === "configured" && requestedUser === props.pairing?.userId) {
      try {
        window.sessionStorage.removeItem(`cloud.app-pairing:${requestedUser}:${requestedUser}`);
      } catch {}
      // a confirmed identity continues the pairing on its own page, after the install step
      documentNavigate(`/me/security/pair?${new URLSearchParams({ pairDevice: requestedUser })}`, { replace: true });
    }
  });
  let disposed = false;
  onCleanup(() => {
    disposed = true;
  });
  const load = () => {
    setError(undefined);
    setReadRequested(true);
    setReadIntent("replace");
    return devices.refresh();
  };
  const renameMutation = mutation.create({
    mutation: async ({ device, name }: { device: AppDeviceView; name: string }, { abortSignal }) => {
      setError(undefined);
      try {
        await checked(
          await approvalApi.manage.devices.update.$post(
            { json: { operation: "rename", deviceId: device.id, name } },
            approvalRequestOptions(abortSignal),
          ),
        );
        toast(t().saved, { status: "ok" });
      } catch (cause) {
        if (!disposed && !abortSignal.aborted) setError(cause);
        throw cause;
      }
    },
  });
  const rename = async (device: AppDeviceView) => {
    if ((await renameMutation.mutate({ device, name: name().trim() })) !== "success") return;
    if (!disposed) setEditing(undefined);
    setReadIntent("confirm");
    await devices.refresh();
  };
  const editingDevice = () => activeDevices().find((device) => device.id === editing());
  const deviceLine = (device: AppDeviceView) =>
    [
      device.assisted ? t().assisted : t().self,
      t().created({ date: dates.formatDateTime(device.createdAt, { locale: locale() }) }),
      device.lastUsedAt ? t().used({ date: dates.formatDateTime(device.lastUsedAt, { locale: locale() }) }) : t().never,
    ].join(" · ");
  return (
    <>
      <Section
        id="devices"
        icon="device-mobile"
        title={t().devices}
        count={page() ? activeDevices().length : undefined}
        actions={
          props.availability === "configured"
            ? // pairing is its own page; the section leads there
              devices.error() && !page()
              ? [
                  { label: t().pair, icon: "plus", disabled: !props.pairing, href: PAIR_PAGE },
                  { label: t().tryAgain, icon: "refresh", onClick: () => void load() },
                ]
              : [{ label: t().pair, icon: "plus", disabled: !props.pairing, href: PAIR_PAGE }]
            : undefined
        }
        // the way to the sign-in app; further devices load as the list's end comes near
        more={props.pairing?.appOrigin ? { label: t().install, onClick: install.start, forward: true } : undefined}
      >
        <Show when={props.availability !== "configured"}>
          <ApprovalNotice state={props.availability} admin={props.admin} settingsLink={props.admin} />
        </Show>
        <ApprovalFeedback error={error()} retry={page() && readFailed() && !actionError() ? () => void load() : undefined} />
        <Show
          when={
            props.initial === null &&
            !page() &&
            !devices.loading() &&
            !devices.refreshing() &&
            !devices.error() &&
            props.availability === "configured"
          }
        >
          <Failed illustration={<Illustration name="error" />} text={t().failure} onRetry={() => void load()} />
        </Show>
        <Show
          when={
            (!devices.loading() && (!devices.refreshing() || readIntent() === "confirm" || readFailed())) ||
            (page() !== undefined && activeDevices().length === 0)
          }
          fallback={<Loading rows={page() ? activeDevices().length : 1} lines={2} />}
        >
          <Show when={page()}>
            <Show
              when={activeDevices().length}
              fallback={
                <Show when={props.availability === "configured"}>
                  <Empty
                    illustration={<Illustration name="welcome" />}
                    text={t().empty}
                    inlineAction={props.pairing ? { label: t().pair, href: PAIR_PAGE } : undefined}
                  />
                </Show>
              }
            >
              {/* a person's devices are not bounded: only those in view are drawn, and the next page loads at the end */}
              <VirtualList
                label={t().devices}
                items={activeDevices()}
                rowKey={(device) => device.id}
                lines={2}
                marked
                paging={devices}
                row={(device) => (
                  <Row
                    mark={DEVICE_MARK}
                    lines={[device().name, deviceLine(device())]}
                    end={
                      <Menu
                        label={t().deviceActions({ name: device().name })}
                        disabled={busy()}
                        items={[
                          {
                            label: t().rename,
                            icon: "pencil",
                            onClick: () => {
                              setEditing(device().id);
                              setName(device().name);
                            },
                          },
                          // Revoking needs approval on a paired device, which only a configured Cloud can ask for.
                          ...(props.pairing
                            ? [
                                {
                                  label: t().revoke,
                                  icon: "device-mobile-off",
                                  danger: true,
                                  onClick: () => setRevoking({ device: device() }),
                                },
                              ]
                            : []),
                        ]}
                      />
                    }
                  />
                )}
              />
            </Show>
          </Show>
        </Show>
      </Section>
      <Dialog
        title={t().rename}
        open={editingDevice() !== undefined}
        onOpenChange={(open) => {
          if (!open && !busy()) setEditing(undefined);
        }}
        foot={
          <>
            <Button disabled={busy()} onClick={() => setEditing(undefined)}>
              {t().back}
            </Button>
            <Button
              variant="primary"
              mutation={renameMutation}
              busy={devices.loading() || devices.refreshing() || devices.loadingMore()}
              failed={false}
              disabled={!name().trim()}
              onClick={() => {
                const device = editingDevice();
                if (device) void rename(device);
              }}
            >
              {t().save}
            </Button>
          </>
        }
      >
        {/* k2b-ui gap: Input has no maxLength; the server refuses names over 80 characters. */}
        <Field name="name" label={t().name} required>
          <Input value={name()} onInput={setName} />
        </Field>
      </Dialog>
      {install.dialog()}
      <Show when={revoking()}>
        {(current) => (
          <Show when={props.pairing}>
            {(pairing) => (
              <RevokeDevice
                userId={pairing().userId}
                device={current().device}
                resume={current().resume}
                onCancelFailed={() => toast(t().cancelToast, { status: "bad" })}
                onClose={() => {
                  setRevoking(undefined);
                  setReadIntent("confirm");
                  setReadRequested(true);
                  void devices.refresh();
                }}
              />
            )}
          </Show>
        )}
      </Show>
    </>
  );
}
