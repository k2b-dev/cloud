import { openAccessDialog } from "@k2b/cloud/access/v2";
import { chooseFiles } from "@k2b/cloud/browser/files";
import { formatBytes } from "@k2b/cloud/shared";
import { AdminWorkspace } from "@k2b/cloud/ssr/islands";
import { refreshCurrentPath, swapPage } from "@k2b/ssr/nav";
import { mutation } from "@k2b/stdlib/solid";
import {
  Bar,
  Button,
  Canvas,
  confirm,
  Dialog,
  Field,
  HeadSearch,
  Icon,
  Input,
  Menu,
  type NavProps,
  Pane,
  Text,
  useLocale,
  useToast,
} from "@k2b/ui/v2";
import { createSignal, For, onCleanup, Show } from "solid-js";
import { apiClient } from "../../api/client";
import { TEMPLATE_LIMIT } from "../../document-assets";
import type { FileTemplate, TemplatePage } from "../../template-contracts";
import { type AdminLocation, adminHref } from "../admin-location";
import { read } from "./actions";
import { type AdminClock, useAdminFormat } from "./format";
import { filesAdminMessages } from "./messages";

export type TemplatesData = { location: AdminLocation; templates: TemplatePage };

/** A template's sign by its file's extension. */
const templateKind = (filename: string) => {
  const ext = filename.split(".").pop()?.toLowerCase() ?? "";
  if (ext === "pdf") return { kind: "pdf", icon: "file-type-pdf" };
  if (["xls", "xlsx", "ods", "csv"].includes(ext)) return { kind: "xls", icon: "file-spreadsheet" };
  return { kind: "doc", icon: "file-text" };
};

/** The file of a template as the API takes it: its name and its bytes in base64. */
const filePayload = async (file: File) => {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 8192) binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  return { filename: file.name, content: btoa(binary) };
};

/**
 * Vorlagen: files from which people make new files, with who may use them; a template without any rule is for the
 * administration only, in the waiting tone. A row opens the template to edit its name, description, file and access.
 * Ported from cloud-dev/files-admin-v2 v2 (screens 21–23).
 */
export default function Templates(props: TemplatesData & { nav: NavProps; clock: AdminClock }) {
  const locale = useLocale();
  const t = () => filesAdminMessages.resolve([locale()]).t;
  const f = useAdminFormat(() => props.clock);
  const toast = useToast();
  const location = () => props.location;
  const href = (patch: Partial<AdminLocation>) => adminHref(location(), patch);
  const items = () => props.templates.items;
  const limit = () => formatBytes(TEMPLATE_LIMIT, { locale: locale(), mode: "iec" });
  const accessText = (template: FileTemplate) => {
    const access = template.access;
    if (!access || access.count === 0) return undefined;
    const names = access.names.map((name) => (name === "*" ? t().everyone : name));
    return `${names.slice(0, 2).join(", ")}${access.count > 2 ? ` +${access.count - 2}` : ""}`;
  };

  // the access of a template, in the shared dialog with its one level "use"
  const leaving = new AbortController();
  onCleanup(() => leaving.abort());
  let openingAccess = false;
  const editAccess = async (template: FileTemplate) => {
    if (openingAccess) return;
    openingAccess = true;
    try {
      const entries = await read<Parameters<typeof openAccessDialog>[0]["initialEntries"]>(
        await apiClient.templates.admin[":id"].grants.$get({ param: { id: template.id } }, { init: { signal: leaving.signal } }),
        t().failed,
      );
      if (leaving.signal.aborted) return;
      const changed = await openAccessDialog({
        target: { type: "filesv2.template", id: template.id },
        resourceName: template.name,
        subtitle: t().templates,
        initialEntries: entries,
        allowedLevels: [{ level: "read", label: t().useLevel }],
        grantAccess: async (principal) => {
          if (principal.type === "public") throw new Error(t().failed);
          return read(await apiClient.templates.admin[":id"].grants.$post({ param: { id: template.id }, json: { principal } }), t().failed);
        },
        // templates have one level, so there is nothing to change
        updateAccess: async () => {},
        revokeAccess: async (accessId) => {
          await read(
            await apiClient.templates.admin[":id"].grants[":accessId"].$delete({ param: { id: template.id, accessId } }),
            t().failed,
          );
        },
        signal: leaving.signal,
      });
      if (changed) refreshCurrentPath();
    } catch (error) {
      if (!leaving.signal.aborted) toast(error instanceof Error && error.message ? error.message : t().failed, { status: "bad" });
    } finally {
      openingAccess = false;
    }
  };
  const remove = async (template: FileTemplate) => {
    if (
      !(await confirm({
        title: t().deleteTemplateQuestion({ name: template.name }),
        description: t().deleteTemplateText,
        confirm: t().delete,
        cancel: t().cancel,
      }))
    )
      return;
    try {
      await read(await apiClient.templates.admin[":id"].$delete({ param: { id: template.id } }), t().failed);
      setEditing(undefined);
      toast(t().done, { status: "ok" });
      refreshCurrentPath();
    } catch (error) {
      toast(error instanceof Error && error.message ? error.message : t().failed, { status: "bad" });
    }
  };

  // the editor: a new template or an existing one
  const [editing, setEditing] = createSignal<FileTemplate | "new">();
  const [name, setName] = createSignal("");
  const [description, setDescription] = createSignal("");
  const [file, setFile] = createSignal<File>();
  const [problem, setProblem] = createSignal<string>();
  const startEdit = (template: FileTemplate | "new") => {
    setName(template === "new" ? "" : template.name);
    setDescription(template === "new" ? "" : template.description);
    setFile(undefined);
    setProblem(undefined);
    setEditing(template);
  };
  const choose = async () => {
    const [picked] = await chooseFiles({ maxBytes: TEMPLATE_LIMIT });
    if (!picked) return;
    if (picked.size > TEMPLATE_LIMIT) {
      setProblem(t().templateTooLarge({ size: limit() }));
      return;
    }
    setProblem(undefined);
    setFile(picked);
    if (!name()) setName(picked.name.replace(/\.[^.]+$/, ""));
  };
  const saving = mutation.create({
    mutation: async (input: { current: FileTemplate | "new"; name: string; description: string; file?: File }, { abortSignal }) => {
      setProblem(undefined);
      try {
        const payload = input.file ? await filePayload(input.file) : undefined;
        if (input.current === "new") {
          if (!payload) throw new Error(t().noFile);
          await read(
            await apiClient.templates.admin.$post(
              { json: { ...payload, name: input.name, description: input.description } },
              { init: { signal: abortSignal } },
            ),
            t().failed,
          );
        } else
          await read(
            await apiClient.templates.admin[":id"].$patch(
              { param: { id: input.current.id }, json: { name: input.name, description: input.description, file: payload } },
              { init: { signal: abortSignal } },
            ),
            t().failed,
          );
      } catch (error) {
        setProblem(error instanceof Error && error.message ? error.message : t().failed);
        throw error;
      }
    },
  });
  const save = async () => {
    const current = editing();
    if (!current) return;
    if ((await saving.mutate({ current, name: name().trim(), description: description(), file: file() })) === "success") {
      setEditing(undefined);
      toast(t().saved2, { status: "ok" });
      refreshCurrentPath();
    }
  };
  const current = () => {
    const value = editing();
    return value && value !== "new" ? value : undefined;
  };

  return (
    <AdminWorkspace
      nav={props.nav}
      head={
        <Bar
          start={
            <Text muted>
              {t().templateCount({ count: items().length })} · {t().templateLimit({ size: limit() })}
            </Text>
          }
          end={
            <>
              <HeadSearch
                name="q"
                label={t().searchTemplates}
                value={location().q ?? ""}
                send={{
                  action: "/admin/filesv2",
                  params: [["view", "templates"]],
                  onSearch: (text) => void swapPage(href({ q: text.trim() || undefined, after: undefined }), { replace: true }),
                }}
              />
              <Button variant="primary" icon="plus" floats onClick={() => startEdit("new")}>
                {t().newTemplate}
              </Button>
            </>
          }
        />
      }
    >
      <Pane label={t().templates} scrollKey="files-admin-templates">
        <Canvas label={t().templates} height="fill">
          <div class="fa">
            <Show
              when={items().length > 0}
              fallback={
                <div class="fa-empty">
                  <span class="fa-ic">
                    <Icon name="file-description" />
                  </span>
                  <Show when={location().q} fallback={<div class="fa-t1">{t().templatesEmpty}</div>}>
                    <div class="fa-t2">{t().noTemplatesSearch({ search: location().q! })}</div>
                  </Show>
                  <Show when={!location().q}>
                    <div class="fa-t2">{t().templatesEmptyText}</div>
                    <div class="fa-acts">
                      <Button variant="primary" icon="plus" onClick={() => startEdit("new")}>
                        {t().newTemplate}
                      </Button>
                    </div>
                  </Show>
                </div>
              }
            >
              <table class="fa-t" data-rows="">
                <thead>
                  <tr>
                    <th>{t().template}</th>
                    <th>{t().templateFile}</th>
                    <th>{t().whoMayUse}</th>
                    <th>{t().modified}</th>
                    <th>
                      <span class="fa-sr">{t().actions}</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  <For each={items()}>
                    {(template) => (
                      <tr>
                        <td data-fit="">
                          <div class="fa-cell">
                            <span class="fa-sign" data-kind={templateKind(template.filename).kind} aria-hidden="true">
                              <Icon name={templateKind(template.filename).icon} />
                            </span>
                            <button type="button" class="fa-open fa-ttl fa-trunc" onClick={() => startEdit(template)}>
                              {template.name}
                            </button>
                          </div>
                        </td>
                        <td data-fit="">
                          <span class="fa-trunc">
                            <span class="fa-mono fa-muted">{template.filename}</span>
                            <span class="fa-muted fa-small"> · {f.bytes(template.size)}</span>
                          </span>
                        </td>
                        <td data-fit="">
                          <Show
                            when={accessText(template)}
                            fallback={
                              <span class="fa-state" data-tone="warn">
                                {t().adminOnly}
                              </span>
                            }
                          >
                            {(text) => <span class="fa-trunc">{text()}</span>}
                          </Show>
                        </td>
                        <td class="fa-muted fa-tab">{f.short(template.updatedAt)}</td>
                        <td data-end="">
                          <span class="fa-ra">
                            <Button variant="ghost" onClick={() => void editAccess(template)}>
                              {t().access}
                            </Button>
                          </span>{" "}
                          <span class="fa-dots">
                            <Menu
                              label={t().actionsFor({ name: template.name })}
                              items={[
                                { label: t().edit, icon: "pencil", onClick: () => startEdit(template) },
                                { label: t().editAccess, icon: "shield", onClick: () => void editAccess(template) },
                                { label: t().delete, icon: "trash", danger: true, onClick: () => void remove(template) },
                              ]}
                            />
                          </span>
                        </td>
                      </tr>
                    )}
                  </For>
                </tbody>
              </table>
              <For each={items()}>
                {(template) => (
                  <button type="button" class="fa-prow" onClick={() => startEdit(template)}>
                    <span class="fa-sign" data-kind={templateKind(template.filename).kind} aria-hidden="true">
                      <Icon name={templateKind(template.filename).icon} />
                    </span>
                    <div class="fa-pb">
                      <div class="fa-l1">{template.name}</div>
                      <div class="fa-l2">
                        <Show
                          when={accessText(template)}
                          fallback={
                            <span class="fa-state" data-tone="warn">
                              {t().adminOnly}
                            </span>
                          }
                        >
                          {(text) => text()}
                        </Show>{" "}
                        · {f.bytes(template.size)}
                      </div>
                    </div>
                  </button>
                )}
              </For>
              <Show when={location().after || props.templates.next}>
                <div class="fa-lfoot">
                  <Show when={location().after}>
                    <Button href={href({ after: undefined })}>{t().first}</Button>
                  </Show>
                  <Show when={props.templates.next}>{(next) => <Button href={href({ after: next() })}>{t().more}</Button>}</Show>
                </div>
              </Show>
            </Show>
          </div>
        </Canvas>
      </Pane>
      <Dialog
        title={editing() === "new" ? t().newTemplate : t().editTemplate}
        open={!!editing()}
        onOpenChange={(open) => !open && !saving.loading() && setEditing(undefined)}
        foot={
          <>
            <Show when={current()}>
              {(template) => (
                <Button variant="text" disabled={saving.loading()} onClick={() => void remove(template())}>
                  {t().deleteTemplate}
                </Button>
              )}
            </Show>
            <Button disabled={saving.loading()} onClick={() => setEditing(undefined)}>
              {t().cancel}
            </Button>
            <Button
              variant="primary"
              mutation={saving}
              failed={false}
              disabled={!name().trim() || (editing() === "new" && !file())}
              action={save}
            >
              {t().save}
            </Button>
          </>
        }
      >
        <Field label={t().templateName}>
          <Input value={name()} onInput={setName} maxLength={160} disabled={saving.loading()} />
        </Field>
        <Field label={t().templateDescription} optional="optional">
          <Input value={description()} onInput={setDescription} maxLength={2000} disabled={saving.loading()} />
        </Field>
        <Field label={t().templateFile} hint={`${t().templateLimit({ size: limit() })}. ${t().templateSnapshot}`} error={problem()}>
          <Input
            value={file()?.name ?? current()?.filename ?? ""}
            placeholder={t().noFile}
            disabled
            end={
              <Button variant="ghost" icon="upload" disabled={saving.loading()} onClick={() => void choose()}>
                {current() || file() ? t().replaceFile : t().chooseFile}
              </Button>
            }
          />
        </Field>
        <Show when={current()}>
          {(template) => (
            <Field label={t().whoMayUse} hint={t().accessHint}>
              <Input
                value={accessText(template()) ?? t().adminOnly}
                disabled
                end={
                  <Button variant="ghost" icon="shield" onClick={() => void editAccess(template())}>
                    {t().editAccess}
                  </Button>
                }
              />
            </Field>
          )}
        </Show>
      </Dialog>
    </AdminWorkspace>
  );
}
