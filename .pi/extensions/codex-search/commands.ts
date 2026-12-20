import { type Static, Type } from "typebox";

const text = Type.String({ pattern: "\\S" });
const index = Type.Integer({ minimum: 0 });
const ref_id = Type.String({
  pattern: "\\S",
  description: "URL or reference ID from a previous result in this session.",
});
const query = Type.Object(
  {
    q: text,
    recency: Type.Optional(Type.Integer({ minimum: 0, description: "Limit the search to the last N days." })),
    domains: Type.Optional(Type.Array(text, { description: "Restrict the search to these domains." })),
  },
  { additionalProperties: false },
);

// Match the commands advertised by Codex's standalone web.run tool.
export const parameters = Type.Object(
  {
    search_query: Type.Optional(Type.Array(query, { minItems: 1, maxItems: 4, description: "Search the web." })),
    literature_search_query: Type.Optional(
      Type.Array(query, { minItems: 1, description: "Search research papers on supported Codex models." }),
    ),
    image_query: Type.Optional(Type.Array(query, { minItems: 1, description: "Search for images." })),
    open: Type.Optional(
      Type.Array(Type.Object({ ref_id, lineno: Type.Optional(index) }, { additionalProperties: false }), {
        minItems: 1,
        description: "Open a page, optionally centered on a line.",
      }),
    ),
    click: Type.Optional(
      Type.Array(Type.Object({ ref_id, id: index }, { additionalProperties: false }), {
        minItems: 1,
        description: "Follow a numbered link on a previously opened page.",
      }),
    ),
    find: Type.Optional(
      Type.Array(Type.Object({ ref_id, pattern: text }, { additionalProperties: false }), {
        minItems: 1,
        description: "Find text in a page.",
      }),
    ),
    screenshot: Type.Optional(
      Type.Array(Type.Object({ ref_id, pageno: index }, { additionalProperties: false }), {
        minItems: 1,
        description: "Request a PDF page screenshot. Page numbers start at zero.",
      }),
    ),
    response_length: Type.Optional(Type.Enum(["short", "medium", "long"], { type: "string" })),
  },
  { additionalProperties: false, minProperties: 1 },
);

export type SearchCommands = Static<typeof parameters>;
