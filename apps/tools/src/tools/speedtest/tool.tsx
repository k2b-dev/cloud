import type { Tool } from "../tool";
import SpeedTest from "./SpeedTest.island";
import { speedtestServer } from "./server";

// Read while the site is built. The island gets the address as a property of its page.
const server = speedtestServer(process.env.TOOLS_SPEEDTEST_SERVER);

export const speedtest: Tool = {
  id: "speedtest",
  icon: "gauge",
  category: "network",
  text: {
    de: { name: "Speedtest", description: "Download, Upload, Ping und Jitter messen." },
    en: { name: "Speed test", description: "Measure download, upload, ping, and jitter." },
  },
  keywords: ["internet", "connection", "download", "upload", "ping", "jitter", "geschwindigkeit", "verbindung"],
  featured: true,
  connect: server,
  page: (site) => <SpeedTest site={site} server={server} />,
};
