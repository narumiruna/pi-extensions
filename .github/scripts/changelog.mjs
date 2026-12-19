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

// Changesets requests lines for all packages together. Share lookups across package summaries.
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

async function credits(commit) {
  if (!commit) return "";
  const pull = await lookup(commit);
  if (!pull) return ` ([\`${commit.slice(0, 7)}\`](${repositoryUrl}/commit/${commit}))`;
  const link = `[#${pull.number}](${repositoryUrl}/pull/${pull.number})`;
  const people = pull.authors.map((login) => `[@${login}](https://github.com/${login})`);
  return ` (${link}${people.length ? ` by ${people.join(" & ")}` : ""})`;
}

export default {
  async getReleaseLine(changeset) {
    const [first, ...rest] = changeset.summary.split("\n").map((line) => line.trimEnd());
    const credit = await credits(changeset.commit);
    return [`- ${first}${credit}`, ...rest.map((line) => (line ? `  ${line}` : ""))].join("\n");
  },

  getDependencyReleaseLine(_changesets, dependencies) {
    if (!dependencies.length) return "";
    const versions = dependencies.map(({ name, newVersion }) => {
      const directory = name.split("/").at(-1);
      const anchor = newVersion.toLowerCase().replace(/[.+]/gu, "");
      return `  - [${name}@${newVersion}](${repositoryUrl}/blob/main/packages/${directory}/CHANGELOG.md#${anchor})`;
    });
    return ["- Updated dependencies", ...versions].join("\n");
  },
};
