import { List, Pane, Row, Workspace } from "../src/v2";

export type ListCutProps = {
  /** `List cut`: every line of the rows on one line, cut with "…" (#6120). */
  cut?: boolean;
  /** The width of the column the list stands in, in px; without it the pane's whole width. */
  column?: number;
};

const documents = [
  { name: "Quarterly report of the northern region with all appendices, notes and the signed cover letter", facts: "PDF · 2.4 MB" },
  { name: "Minutes", facts: "PDF · 80 KB" },
  {
    name: "Floor plan of the second storey after the renovation of the east wing",
    facts: "Drawing by the architects' office, revised after the site meeting in spring · 12 MB",
  },
];

/** A list of documents whose names differ in length, as a list of file names or subjects does. */
export const ListCutFixture = (props: ListCutProps) => (
  <Workspace>
    <Pane label="Documents">
      <div id="column" style={props.column === undefined ? undefined : { width: `${props.column}px` }}>
        <List label="Documents" cut={props.cut}>
          {documents.map((entry, index) => (
            <Row lines={[entry.name, entry.facts]} href={`#document-${index}`} />
          ))}
        </List>
      </div>
    </Pane>
  </Workspace>
);
