import { defineEval } from "@grok/agent-sdk/evals";

export default defineEval({
  tags: ["smoke"],
  description: "A verbal brief is created by the local Hermes tool.",
  async test(t) {
    await t.send(
      "Write a verbal brief. WHAT: a one-page greenhouse card. WHO: the grower. OUTPUT: a short brief. DONE: the brief names the crop."
    );
    t.succeeded();
    t.calledTool("verbal_brief");
  },
});
