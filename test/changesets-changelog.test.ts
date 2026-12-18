import assert from "node:assert/strict";
import { afterEach, beforeEach, test, vi } from "vitest";
import formatter from "../.github/scripts/changelog.mjs";

const repo = "https://github.com/narumiruna/pi-extensions";
const dependencies = [{ name: "@narumitw/pi-tui-kit", newVersion: "0.77.0" }];
const alice = "[@alice](https://github.com/alice)";
const bob = "[@bob](https://github.com/bob)";
const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubEnv("GITHUB_TOKEN", "fixture");
  vi.stubGlobal("fetch", fetchMock.mockReset());
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function commit(...logins: (string | null)[]) {
  return {
    commit: {
      parents: { totalCount: 1 },
      authors: { pageInfo: { hasNextPage: false }, nodes: logins.map((login) => ({ user: login ? { login } : null })) },
    },
  };
}

function pull(number: number, ...nodes: ReturnType<typeof commit>[]) {
  return {
    number,
    merged: true,
    baseRefName: "main",
    commits: { pageInfo: { hasNextPage: false, endCursor: "cursor" }, nodes },
  };
}

function source(...nodes: ReturnType<typeof pull>[]) {
  return { associatedPullRequests: { pageInfo: { hasNextPage: false }, nodes } };
}

function reply(repository: object) {
  fetchMock.mockResolvedValueOnce(Response.json({ data: { repository } }));
}

test("groups only identical contributor sets, shares lookups and preserves multiline summaries", async () => {
  const [a, b, c, d] = ["a", "b", "c", "d"].map((letter) => letter.repeat(40));
  const merge = commit("merger");
  merge.commit.parents.totalCount = 2;
  const joint = source(pull(12, commit("alice", "bob"), commit("alice", null, "claude", "Copilot", "ci[bot]"), merge));
  reply({
    [`c${a}`]: joint,
    [`c${b}`]: source(pull(11, commit("alice"))),
    [`c${c}`]: source(pull(10, commit("bob"), commit("alice"))),
    [`c${d}`]: joint,
  });
  const [line, updated] = await Promise.all([
    formatter.getReleaseLine({ commit: a, summary: "Add a setting.\n\nUse `true` to enable." }),
    formatter.getDependencyReleaseLine(
      [a, b, c, a, d].map((commit) => ({ commit })),
      dependencies,
    ),
  ]);
  assert.equal(line, `- Add a setting. ([#12](${repo}/pull/12) by ${alice} & ${bob})\n\n  Use \`true\` to enable.`);
  assert.equal(
    updated,
    `- Updated dependencies ([#10](${repo}/pull/10), [#12](${repo}/pull/12) by ${alice} & ${bob}; [#11](${repo}/pull/11) by ${alice})\n  - @narumitw/pi-tui-kit@0.77.0`,
  );
  await formatter.getReleaseLine({ commit: b, summary: "Another package." });
  assert.equal(fetchMock.mock.calls.length, 1);
  const [url, options] = fetchMock.mock.calls[0];
  assert.equal(url, "https://api.github.com/graphql");
  assert.equal(new Headers(options?.headers).get("authorization"), "Bearer fixture");
  const { query } = JSON.parse(String(options?.body));
  for (const sha of [a, b, c, d]) assert.equal(query.split(`oid: "${sha}"`).length, 2);
});

test("includes contributors on later pages of a PR", async () => {
  const sha = "e".repeat(40);
  const first = pull(42, commit("alice"));
  first.commits.pageInfo.hasNextPage = true;
  reply({ [`c${sha}`]: source(first) });
  reply({ pullRequest: pull(42, commit("bob")) });
  const line = await formatter.getReleaseLine({ commit: sha, summary: "Fix." });
  assert.equal(line, `- Fix. ([#42](${repo}/pull/42) by ${alice} & ${bob})`);
  assert.match(JSON.parse(String(fetchMock.mock.calls[1][1]?.body)).query, /after: "cursor"/u);
});

test("does not guess PRs, authors or uncommitted changeset links", async () => {
  const [unknown, ambiguous, unlinked] = ["1", "2", "3"].map((letter) => letter.repeat(40));
  reply({
    [`c${unknown}`]: source({ ...pull(1), merged: false }, { ...pull(2), baseRefName: "dev" }),
    [`c${ambiguous}`]: source(pull(3), pull(4)),
    [`c${unlinked}`]: source(pull(5, commit(null))),
  });
  const updated = await formatter.getDependencyReleaseLine(
    [unknown, ambiguous, unlinked].map((commit) => ({ commit })),
    dependencies,
  );
  assert.equal(
    updated,
    `- Updated dependencies ([#5](${repo}/pull/5); [\`1111111\`](${repo}/commit/${unknown}), [\`2222222\`](${repo}/commit/${ambiguous}))\n  - @narumitw/pi-tui-kit@0.77.0`,
  );
  assert.equal(await formatter.getReleaseLine({ summary: "Local." }), "- Local.");
  assert.equal(await formatter.getDependencyReleaseLine([], []), "");
});

test("keeps commit links without credentials or when the GitHub query fails", async () => {
  const sha = "f".repeat(40);
  const change = { commit: sha, summary: "Fix." };
  const expected = `- Fix. ([\`fffffff\`](${repo}/commit/${sha}))`;
  vi.stubEnv("GITHUB_TOKEN", undefined);
  assert.equal(await formatter.getReleaseLine(change), expected);
  assert.equal(fetchMock.mock.calls.length, 0);
  vi.stubEnv("GITHUB_TOKEN", "fixture");
  const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
  fetchMock.mockResolvedValueOnce(Response.json({ errors: [{ message: "private error details" }] }));
  assert.equal(await formatter.getReleaseLine(change), expected);
  assert.equal(warning.mock.calls.length, 1);
  assert.doesNotMatch(String(warning.mock.calls[0]), /private error details/u);
});
