const repository = "narumiruna/pi-extensions";
const repositoryUrl = `https://github.com/${repository}`;
const commitPage = `
  pageInfo { hasNextPage endCursor }
  nodes {
    commit {
      parents(first: 1) { totalCount }
      authors(first: 100) { pageInfo { hasNextPage } nodes { user { login } } }
    }
  }`;

async function query(fields) {
  const [owner, name] = repository.split("/");
  const response = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: { authorization: `Bearer ${process.env.GITHUB_TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify({ query: `query { repository(owner: "${owner}", name: "${name}") { ${fields} } }` }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error("GitHub request failed");
  const { data, errors } = await response.json();
  if (errors?.length || !data?.repository) throw new Error("Incomplete GitHub response");
  return data.repository;
}

async function sourcePull(source) {
  if (!source || source.associatedPullRequests.pageInfo.hasNextPage) return;
  const pulls = source.associatedPullRequests.nodes.filter((pr) => pr.merged && pr.baseRefName === "main");
  if (pulls.length !== 1) return;
  const [pull] = pulls;
  const authors = new Set();
  let page = pull.commits;
  while (true) {
    for (const { commit } of page.nodes) {
      if (commit.parents.totalCount > 1) continue;
      if (commit.authors.pageInfo.hasNextPage) return { number: pull.number, authors: [] };
      for (const { user } of commit.authors.nodes) {
        const login = user?.login;
        if (login && !/(?:\[bot\]$|^copilot$|^claude$)/iu.test(login)) authors.add(login);
      }
    }
    if (!page.pageInfo.hasNextPage) return { number: pull.number, authors: [...authors] };
    const after = JSON.stringify(page.pageInfo.endCursor);
    const { pullRequest } = await query(`pullRequest(number: ${pull.number}) {
      commits(first: 100, after: ${after}) { ${commitPage} }
    }`);
    page = pullRequest.commits;
  }
}

// Changesets requests lines for all packages together. Share each lookup across consumers.
const lookups = new Map();
const pending = [];

function lookup(commit) {
  if (!process.env.GITHUB_TOKEN || !/^[a-f0-9]{40}$/u.test(commit)) return;
  if (!lookups.has(commit)) {
    lookups.set(commit, Promise.withResolvers());
    pending.push(commit);
    if (pending.length === 1) queueMicrotask(loadPending);
  }
  return lookups.get(commit).promise;
}

async function loadPending() {
  const commits = pending.splice(0);
  while (commits.length) {
    // Bound the nested PR, commit and author connections under GitHub's GraphQL node limit.
    const batch = commits.splice(0, 10);
    const fields = batch.map(
      (sha) => `c${sha}: object(oid: "${sha}") {
        ... on Commit {
          associatedPullRequests(first: 2) {
            pageInfo { hasNextPage }
            nodes { number merged baseRefName commits(first: 100) { ${commitPage} } }
          }
        }
      }`,
    );
    const data = await query(fields.join("\n")).catch(warnLookupFailure);
    for (const sha of batch) {
      lookups.get(sha).resolve(sourcePull(data?.[`c${sha}`]).catch(warnLookupFailure));
    }
  }
}

function warnLookupFailure() {
  console.warn("Could not load GitHub changelog credits. Using commit links for unresolved changesets.");
}

async function credits(changesets) {
  const commits = [...new Set(changesets.map(({ commit }) => commit).filter(Boolean))];
  const pulls = await Promise.all(commits.map(lookup));
  const groups = new Map();
  const fallbacks = [];
  for (const [index, pull] of pulls.entries()) {
    if (!pull) {
      const sha = commits[index];
      fallbacks.push(`[\`${sha.slice(0, 7)}\`](${repositoryUrl}/commit/${sha})`);
      continue;
    }
    const key = pull.authors.toSorted().join(",");
    if (!groups.has(key)) groups.set(key, { authors: pull.authors, numbers: new Set() });
    groups.get(key).numbers.add(pull.number);
  }
  const parts = [];
  for (const { authors, numbers } of groups.values()) {
    const links = [...numbers].sort((a, b) => a - b).map((n) => `[#${n}](${repositoryUrl}/pull/${n})`);
    const people = authors.map((login) => `[@${login}](https://github.com/${login})`);
    parts.push(links.join(", ") + (people.length ? ` by ${people.join(" & ")}` : ""));
  }
  if (fallbacks.length) parts.push(fallbacks.join(", "));
  return parts.length ? ` (${parts.join("; ")})` : "";
}

export default {
  async getReleaseLine(changeset) {
    const [first, ...rest] = changeset.summary.split("\n").map((line) => line.trimEnd());
    return [`- ${first}${await credits([changeset])}`, ...rest.map((line) => (line ? `  ${line}` : ""))].join("\n");
  },

  async getDependencyReleaseLine(changesets, dependencies) {
    if (!dependencies.length) return "";
    const versions = dependencies.map((dep) => `  - ${dep.name}@${dep.newVersion}`);
    return [`- Updated dependencies${await credits(changesets)}`, ...versions].join("\n");
  },
};
