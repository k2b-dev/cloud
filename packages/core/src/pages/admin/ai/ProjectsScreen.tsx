import { coreClient } from "@k2b/cloud/clients/core";
import { AdminWorkspace } from "@k2b/cloud/ssr/islands";
import { swapPage } from "@k2b/ssr/nav";
import { mutation } from "@k2b/stdlib/solid";
import {
  Bar,
  Button,
  Dialog,
  Facts,
  Illustration,
  Menu,
  type NavProps,
  Notice,
  Pane,
  Path,
  Section,
  StatusRow,
  Table,
  Text,
  useLocale,
  useToast,
} from "@k2b/ui/v2";
import { onCleanup, Show } from "solid-js";
import { StateDot } from "../_area/StateWord";
import { settingsMessages } from "../settings/_components/messages";
import AiStateScreen from "./AiStateScreen";
import { openProjectAccess, readError } from "./content-access";
import type { AiProjectRow, AiProjectsData } from "./content-data";
import { aiContentMessages } from "./content-messages";
import { type ContentAddress, ContentSearch, ContentStart, contentHref, createContentTable } from "./content-parts";
import { aiAreaLink, aiSectionLabel } from "./frame";

/**
 * Projects on v2: the shared AI Projects as a table with search and pages, the open Project beside it with its facts
 * and deeds (permissions, delete). Search, page and the open Project live in the address.
 */
export default function ProjectsScreen(props: { nav: NavProps; data: AiProjectsData }) {
  const locale = useLocale();
  const s = () => settingsMessages.resolve([locale()]).t;
  const t = () => aiContentMessages.resolve([locale()]).t;
  const toast = useToast();
  const data = () => props.data;
  const address = (): ContentAddress => ({ sec: "projects", search: data().search, page: data().page, open: data().open });
  const table = createContentTable(props.data, props.data.projects, async (query, signal) => {
    const response = await coreClient.admin.core["ai-projects"].$get({ query }, { init: { signal } });
    return response.ok ? response.json() : { status: response.status };
  });
  const open = () => data().projects.find((project) => project.shortId === data().open);
  const listHref = () => contentHref({ ...address(), open: null });
  const reload = () => swapPage(window.location.pathname + window.location.search);

  const loading = new AbortController();
  onCleanup(() => loading.abort());

  const editAccessMutation = mutation.create({
    mutation: async ([project]: [project: AiProjectRow], { abortSignal }) => {
      if (await openProjectAccess(project, locale(), AbortSignal.any([loading.signal, abortSignal]))) return reload();
    },
  });
  const editAccess = async (project: AiProjectRow) => editAccessMutation.mutate([project]);
  const deleting = () => removeMutation.loading();
  const removeMutation = mutation.create({
    onBefore: () => ({ intent: { listHref: listHref() } }),
    mutation: async ([project]: [project: AiProjectRow], { abortSignal, intent }) => {
      // k2b-ui gap: a destructive question asks with a red button once #4275 lands (danger: true).
      const agreed = await Dialog.confirm({
        title: s().deleteProject,
        description: s().deleteProjectConfirm({ name: project.name }),
        confirm: s().delete,
      });
      if (!agreed) return;

      const response = await coreClient.admin.core["ai-projects"][":projectId"]
        .$delete({ param: { projectId: project.shortId } }, { init: { signal: abortSignal } })
        .catch(() => null);
      if (response?.ok) return swapPage(intent.listHref);

      if (abortSignal.aborted) throw new DOMException("Aborted", "AbortError");
      const message = response ? await readError(response, s().deleteProjectFailed) : s().deleteProjectFailed;
      throw new Error(message);
    },
    onError: (error, _context, run) => toast(error.message, { status: "bad", retry: () => void run.retry() }),
  });
  const remove = async (project: AiProjectRow) => removeMutation.mutate([project]);
  const adminsText = (project: AiProjectRow) => (project.adminCount === 0 ? s().noAdmins : t().admins({ count: project.adminCount }));
  const noAdmins = () => (
    <Text tone="bad" weight="medium">
      <StateDot /> {s().noAdmins}
    </Text>
  );

  /** The list; beside an open entry it keeps its width and a grip, alone it takes the page (no empty half). */
  const listPane = (split: boolean) => (
    <Pane
      label={t().projectsList}
      width={split ? { min: 420, default: 560 } : undefined}
      scrollKey="admin-ai-projects"
      status={
        // k2b-ui gap: Hero figure (#4360); the summary's count is the statement until the figure type exists
        <StatusRow
          lead={
            data().search
              ? t().matches({ count: data().summary.total, search: data().search })
              : t().projectsLead({ count: data().summary.total })
          }
          facts={[{ value: data().summary.totalAccess.toLocaleString(locale()), after: t().accessAfter }]}
          filters={<ContentStart address={address()} t={t()} />}
        />
      }
    >
      <Show when={data().summary.unmanaged > 0}>
        <Notice tone="bad" title={t().projectsUnmanaged({ count: data().summary.unmanaged })}>
          {t().unmanagedText}
        </Notice>
      </Show>
      <Table
        virtual={{ lines: 1 }}
        label={t().projectsList}
        rows={table.rows()}
        paging={table.paging}
        rowKey={(project) => project.shortId}
        current={data().open ?? undefined}
        open={(project) => ({ href: contentHref({ ...address(), page: table.pageOf(project), open: project.shortId }) })}
        empty={
          data().search
            ? {
                illustration: <Illustration name="search" />,
                text: s().noProjectsMatch({ search: data().search }),
                inlineAction: { label: t().showAll, href: contentHref({ sec: "projects", search: "", page: 1 }) },
              }
            : { illustration: <Illustration name="welcome" />, text: s().noProjects }
        }
        phone={(project) => ({
          // slot for #4208/#4223 (DP): the Project's mark leads the phone row
          lines: [
            project.name,
            <>
              <Show when={project.adminCount === 0} fallback={adminsText(project)}>
                {noAdmins()}
              </Show>
              {` · ${t().entries({ count: project.accessCount })}`}
            </>,
          ],
          time: project.updated,
        })}
        columns={[
          {
            title: s().project,
            width: { min: 180, default: 300 },
            // slot for #4208/#4223 (DP): Column mark, the Project's own symbol (project.icon without "ti ti-", else "folders") in AI_COLOR
            cell: (project) => project.name,
          },
          {
            title: s().admins,
            width: { min: 140, default: 180 },
            cell: (project) => (project.adminCount === 0 ? noAdmins() : adminsText(project)),
          },
          {
            title: s().access,
            width: { min: 72, default: 84 },
            align: "end",
            cell: (project) => project.accessCount.toLocaleString(locale()),
          },
          { title: s().updated, drop: true, cell: (project) => project.updated },
        ]}
      />
    </Pane>
  );
  /** The open entry beside the list; on the phone it is the page, with the way back to the list. */
  const detailPane = (project: AiProjectRow) => (
    <Pane
      detail
      label={project.name}
      back={{ label: t().projectsList, href: listHref() }}
      head={
        <Bar
          start={
            // slot for #4208/#4223 (DP): the tinted object head (ObjectHead, #4360) with the Project's mark; the name stands in
            <Text type="body" weight="strong">
              {project.name}
            </Text>
          }
          end={
            <>
              <Button
                icon="shield"
                mutation={editAccessMutation}
                failed={s().loadProjectPermissionsFailed}
                action={() => void editAccess(project)}
              >
                {s().permissions}
              </Button>
              <Menu
                label={s().actionsFor({ name: project.name })}
                disabled={deleting()}
                items={[{ label: s().deleteProject, icon: "trash", danger: true, onClick: () => void remove(project) }]}
              />
              <Button variant="ghost" icon="x" closes label={t().closeDetail} href={listHref()} />
            </>
          }
        />
      }
    >
      <Show when={project.adminCount === 0}>
        <Notice tone="bad" title={t().noAdminTitle}>
          {t().projectNoAdminText}
        </Notice>
      </Show>
      <Show when={project.description}>
        <Text>{project.description}</Text>
      </Show>
      <Section icon="info-circle" title={t().details}>
        <Facts
          items={[
            { label: s().access, value: t().entries({ count: project.accessCount }) },
            // no admin stands as the notice above; the fact says it only once
            ...(project.adminCount === 0 ? [] : [{ label: s().admins, value: adminsText(project) }]),
            { label: s().updated, value: project.updated },
            { label: t().created, value: project.created },
            { label: t().id, value: project.shortId, mono: true, copy: project.shortId },
          ]}
        />
      </Section>
    </Pane>
  );

  return (
    <Show when={!table.denied()} fallback={<AiStateScreen nav={props.nav} section="projects" kind="noPermission" />}>
      <AdminWorkspace
        nav={props.nav}
        // a detail column only while a Project is open: no empty half (identity rule 5)
        detail={open() ? 440 : undefined}
        head={
          <Bar
            start={
              <Path label={aiAreaLink(locale()).label} items={[aiAreaLink(locale()), { label: aiSectionLabel(locale(), "projects") }]} />
            }
            end={<ContentSearch address={address()} label={s().searchAiProjects} placeholder={t().searchPlaceholder} />}
          />
        }
      >
        <Show when={open()} fallback={listPane(false)}>
          {(project) => (
            <Pane.Split>
              {listPane(true)}
              {detailPane(project())}
            </Pane.Split>
          )}
        </Show>
      </AdminWorkspace>
    </Show>
  );
}
