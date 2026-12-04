import { type AuthContext, getLocale } from "@k2b/cloud/server";
import { Layout } from "@k2b/cloud/ssr";
import type { JSX } from "solid-js";
import { readSpeedtestConfig } from "../../api/speedtest";
import { ssr } from "../../config";
import ColorConverter from "../tools/ColorConverter.island";
import DocumentMarkdown from "../tools/DocumentMarkdown.island";
import EncodingTool from "../tools/EncodingTool.island";
import EncryptionTool from "../tools/EncryptionTool.island";
import HashGenerator from "../tools/HashGenerator.island";
import ImageConverter from "../tools/ImageConverter.island";
import ImageProcessor from "../tools/ImageProcessor.island";
import LoremIpsumGenerator from "../tools/LoremIpsumGenerator.island";
import MailtoGenerator from "../tools/MailtoGenerator.island";
import MarkdownPdf from "../tools/MarkdownPdf.island";
import PasswordGenerator from "../tools/PasswordGenerator.island";
import QrCodeGenerator from "../tools/QrCodeGenerator.island";
import { registryMessages, resolveRegistry, type ToolId } from "../tools/registry";
import SpeedTest from "../tools/SpeedTest.island";
import UuidGenerator from "../tools/UuidGenerator.island";
import WebhookTester from "../tools/WebhookTester.island";
import { loadWebhookTester, type WebhookTesterData } from "../tools/webhook-page-data";

type ToolProps = {
  speedtestConfig?: { server: string; enabled: boolean };
  webhookData?: WebhookTesterData;
};

/** Each island renders the whole Tools screen with its own panes. */
const tools: Record<ToolId, (props: ToolProps) => JSX.Element> = {
  speedtest: (props) => <SpeedTest server={props.speedtestConfig?.server} enabled={props.speedtestConfig?.enabled} />,
  webhooks: (props) => (props.webhookData ? <WebhookTester data={props.webhookData} /> : null),
  image: () => <ImageProcessor />,
  "image-converter": () => <ImageConverter />,
  "document-markdown": () => <DocumentMarkdown />,
  "markdown-pdf": () => <MarkdownPdf />,
  password: () => <PasswordGenerator />,
  uuid: () => <UuidGenerator />,
  lorem: () => <LoremIpsumGenerator />,
  hash: () => <HashGenerator />,
  encoding: () => <EncodingTool />,
  mailto: () => <MailtoGenerator />,
  color: () => <ColorConverter />,
  encryption: () => <EncryptionTool />,
  qr: () => <QrCodeGenerator />,
};

export default ssr<AuthContext>(async (c) => {
  const toolId = c.req.param("toolId");
  if (!toolId) return ssr.error(c, 404);
  const locale = getLocale(c);
  const tool = resolveRegistry(locale).toolById(toolId);
  const labels = registryMessages.resolve([locale]).t;

  if (!tool) return ssr.error(c, 404);

  const speedtestConfig = tool.id === "speedtest" ? await readSpeedtestConfig() : undefined;
  const webhookData = tool.id === "webhooks" ? await loadWebhookTester(c, new URL(c.req.url)) : undefined;
  const breadcrumbs = [{ title: labels.home, href: "/" }, { title: labels.appName, href: "/tools" }, { title: tool.name }];
  return () => (
    <Layout c={c} fullWidth ui="v2" title={breadcrumbs}>
      {tools[tool.id]({ speedtestConfig, webhookData })}
    </Layout>
  );
});
