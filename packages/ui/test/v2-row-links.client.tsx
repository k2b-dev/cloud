import { render } from "solid-js/web";
import { Button, List, Pane, Row, Table, Text, Workspace } from "../src/v2";

const edit = () => {
  location.hash = "edit";
};
const root = document.getElementById("root");
if (!root) throw new Error("Missing test root");
render(
  () => (
    <Workspace>
      <Pane label="Records">
        <List label="Inbox" cut>
          <Row
            lines={["Proposal", "Yesterday"]}
            meta="PDF"
            href="#proposal"
            current
            end={
              <Button variant="ghost" onClick={edit}>
                Edit
              </Button>
            }
          />
          <Row lines={["Preview"]} onOpen={edit} />
          <Row lines={["No attachment"]} />
          <Row lines={["Filed"]} href="#filed" tick={{ done: true, onChange: () => undefined }} />
          <Row lines={["Sender", <Text href="#sender">Anne</Text>]} />
        </List>
        <Table
          label="Documents"
          rows={["Invoice", "Receipt"]}
          rowKey={(row) => row}
          open={(row) => ({ href: `#${row}` })}
          phone={(row) => ({ lines: [row, "Draft"] })}
          columns={[
            { title: "Name", width: { min: 130, default: 220 }, mark: () => ({ icon: "file", color: "#2563eb" }), cell: (row) => row },
            { title: "State", width: { min: 90, default: 150 }, cell: () => "Draft" },
            {
              title: "Actions",
              width: { min: 100, default: 140 },
              cell: (row) =>
                row === "Invoice" ? (
                  <Button variant="text" onClick={edit}>
                    Revise
                  </Button>
                ) : (
                  <Button variant="text" href="#export" disabled>
                    Export
                  </Button>
                ),
            },
          ]}
        />
        <Table
          sticky
          label="In review"
          rows={["Current", "Chosen"]}
          rowKey={(row) => row}
          current="Current"
          color="#0f766e"
          select={{ selected: ["Chosen"], onChange: () => undefined, all: "All", row: (row) => row }}
          open={() => ({ onOpen: edit })}
          columns={[{ title: "Record", width: { min: 120, default: 300 }, cell: (row) => row }]}
        />
      </Pane>
    </Workspace>
  ),
  root,
);
