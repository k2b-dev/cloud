import { Lexer } from "marked";
import { renderToString } from "solid-js/web";
import { AsWrittenFixture, type AsWrittenScene } from "./markdown-as-written.fixture";

/** The page as the server sends it, with a reader that fails or works. */
export const render = (scene: AsWrittenScene, reads: boolean) => {
  const read = Lexer.prototype.blockTokens;
  if (!reads)
    Lexer.prototype.blockTokens = () => {
      throw new Error("Not readable");
    };
  try {
    return renderToString(() => <AsWrittenFixture {...scene} />);
  } finally {
    Lexer.prototype.blockTokens = read;
  }
};
