import { render } from "solid-js/web";
import { List, Row, Text } from "../src/v2";

const root = document.getElementById("root");
if (!root) throw new Error("row-title: missing root");
const title = "Replacement documents for the workshop and the accounting team including delivery information and repair instructions";
render(
  () => (
    <List label="Documents">
      <Row lines={["Short title"]} href="#short" />
      <Row lines={[title]} href="#one" />
      <Row lines={[title, "Delivery information"]} href="#two" />
      <Row lines={[<Text>{title}</Text>, "Delivery information", "Repair instructions"]} titleText={title} href="#three" />
      <Row lines={["W".repeat(150)]} href="#token" />
    </List>
  ),
  root,
);
