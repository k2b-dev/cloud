import { attachWorkspaces } from "@k2b/ui/v2";
import { mount } from "../../../../../../../../../packages/ssr/src/mount";
import NoteWorkspace from "../NoteWorkspace";

// The note's page as Cloud brings it alive: the server's markup stands, and its one island renders over its own wrapper.
mount(NoteWorkspace, 'solid-island[data-file="NoteWorkspace.island.tsx"]');
attachWorkspaces();
