# Native model calls in a child

Select `tools: ["codemode"]` for a job that only needs these model calls.
Neither example needs an MCP server or another work tool.
Give the child the relevant script in its task and tell it to run the script as raw JavaScript in `codemode`.
The job's `provider` and `model` select its chat model, not the classifier or image model that the script calls.
A Pi Accounts binding for chat does not guarantee which account these separate calls use.

Pi's `models` API uses credentials available in the child, such as stored Pi credentials or inherited environment credentials, not a parent-only runtime API key.
Use `models.getAvailableOfType(type, provider)` to check what the child sees.
Availability can depend on the provider account, and the provider can still reject a call.
Only send data that the task permits you to share with that provider; requests can incur costs.
See the [Pi 1.7.0 codemode model reference](https://github.com/earendil-works/pi/blob/v1.7.0/packages/coding-agent/docs/codemode.md#models) for the full API.

## Classify feedback

This example uses GitHub Copilot's `gpt-6-luna-decisions` when the child's account offers it.
Radius also offers classifiers; list that provider's available classifiers before selecting an ID.

```js
const classifiers = await models.getAvailableOfType("classifier", "github-copilot");
const classifier = classifiers.find((model) => model.id === "gpt-6-luna-decisions");
if (!classifier) return "GitHub Copilot's gpt-6-luna-decisions is not available in this child.";

const result = await models.classify(classifier, {
  state: { feedback: "Please add a shortcut to open the report." },
  questions: {
    topic: {
      type: "choice",
      instructions: "Classify this feedback.",
      criteria: { bug: "Something does not work as expected", feature: "A request for new behavior" },
    },
  },
});
if (result.stopReason !== "stop") return result.errorMessage ?? `Classifier ${result.stopReason}.`;
return { topic: result.answers.topic.choice, responseId: result.responseId };
```

`responseId` is optional provider metadata.
The answer is usable without it.

## Generate an image

This example uses OpenRouter's `google/gemini-3.1-flash-image-preview`.
Radius image models are also available when enabled for the organization; list them with `models.getAvailableOfType("image", "radius")`.
Supported values for `aspectRatio` and `size` depend on the model.
Use a size tier such as `"2K"`, not pixel dimensions.

```js
const generators = await models.getAvailableOfType("image", "openrouter");
const generator = generators.find((model) => model.id === "google/gemini-3.1-flash-image-preview");
if (!generator) return "OpenRouter's Gemini 3.1 Flash Image Preview is not available in this child.";

const result = await models.generateImages(
  generator,
  { input: [{ type: "text", text: "A watercolor of a red fox in the snow" }] },
  { aspectRatio: "16:9", size: "2K" },
);
if (result.stopReason !== "stop") return result.errorMessage ?? `Image generation ${result.stopReason}.`;
for (const block of result.output) {
  if (block.type === "image") image(block);
  else text(block.text);
}
```

For both calls, report the provider error or cancellation instead of treating it as a result.
If image options are rejected, check which values the model supports before retrying.
`image(block)` shows the image and gives its temporary file path in the child's codemode result.
Ask the child to include that path in its final text for the main agent, or to report that it got no image.
Do not print or return the base64 image data.

This workflow is separate from [`pi-codex-imagegen`](https://github.com/narumiruna/pi-extensions/tree/main/packages/pi-codex-imagegen), which uses ChatGPT OAuth and writes to an explicit destination.
