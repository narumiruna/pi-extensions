import { defineModule } from "./types.js";

export const gitlabMrModule = defineModule({
  name: "gitlab_mr",
  variables: ["symbol", "number", "link", "state", "pipeline", "review", "status"],
  defaults: {
    format: "[ $symbol$link( · $status) ]($style)",
    symbol: "MR ",
    style: "bold yellow",
    disabled: true,
  },
  values: ({ runtime }) => {
    const snapshot = runtime.gitlabMr;
    if (!snapshot) return undefined;
    return {
      number: snapshot.number,
      link: snapshot.link,
      state: snapshot.state,
      pipeline: snapshot.pipeline,
      review: snapshot.review,
      status: snapshot.status,
    };
  },
});
