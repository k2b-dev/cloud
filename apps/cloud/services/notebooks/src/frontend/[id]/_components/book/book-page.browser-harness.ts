import { collectContextAwareCommands } from "@k2b/cloud/browser/testing";
import { openCloudMobileMenu } from "@k2b/cloud/ssr/MobileNavigation.tsx";
import { attachWorkspaces } from "@k2b/ui/v2";
import { mount } from "../../../../../../../../../packages/ssr/src/mount";
import BookBar from "./BookBar";
import BookCharts from "./BookCharts";
import BookController from "./BookController";
import BookHistory from "./BookHistory";
import BookMermaid from "./BookMermaid";
import BookPager from "./BookPager";
import BookSidebar from "./BookSidebar";

declare global {
  interface Window {
    /** The page is live: every island has mounted and the workspace is attached. */
    bookReady?: boolean;
    /** Opens the phone's shell menu, as its title row does. */
    openShellMenu?: () => void;
    /** Whether Cloud's search offers to hide or show the navigation. */
    navigationCommand?: () => boolean;
  }
}

// Book as a Cloud page brings it alive: the server's markup is there, each island renders again over its own wrapper
// (`@k2b/ssr` mount), and the frame entry attaches the workspace.
const island = (name: string) => `solid-island[data-file="${name}.island.tsx"]`;
mount(BookSidebar, island("BookSidebar"));
mount(BookBar, island("BookBar"));
mount(BookController, island("BookController"));
mount(BookMermaid, island("BookMermaid"));
mount(BookCharts, island("BookCharts"));
mount(BookPager, island("BookPager"));
mount(BookHistory, island("BookHistory"));
attachWorkspaces();
// the phone's shell menu, as its title row opens it: it shows the navigation the page's sidebar provides
window.openShellMenu = () => void openCloudMobileMenu({ apps: [], legalLinks: [] });
window.navigationCommand = () => collectContextAwareCommands().some((command) => command.id === "notebooks.navigation.toggle");
// mount renders every wrapper that is there at once, so the page is live from here
window.bookReady = true;
