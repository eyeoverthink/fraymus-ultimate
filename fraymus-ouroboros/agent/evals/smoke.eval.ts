import { defineEval } from "@grok/agent-sdk/evals";

export default defineEval({
  tags: ["smoke"],
  description: "A brief becomes a checked storyboard proposal, not an external action.",
  async test(t) {
    await t.send("Prepare a nine-second portrait greenhouse animatic: wide, seedlings, macro.");
    t.succeeded();
    t.calledTool("prepare_board");
  },
});
