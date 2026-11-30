import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeAll, test } from "vitest";
import { npmInvocation } from "../scripts/npm-invocation.mjs";
import { createNpmRegistry, expectSuccess, piScopePackages, repositoryRoot } from "./npm-install-fixture.js";

const npmVersion = execFileSync(...npmInvocation(["--version"]), { encoding: "utf8" }).trim();
let registry: Awaited<ReturnType<typeof createNpmRegistry>>;
beforeAll(async () => {
  registry = await createNpmRegistry();
});
afterEach(() => registry?.cancelCommands());
afterAll(async () => {
  await registry?.close();
});

function scriptFixture(allowScripts?: Record<string, boolean>) {
  return registry.fixture({ dependencies: { "policy-script": "1.0.0" }, ...(allowScripts ? { allowScripts } : {}) });
}

async function lock(cwd: string, extra: string[] = []) {
  expectSuccess(await registry.npm(cwd, ["install", "--package-lock-only", "--ignore-scripts", ...extra]));
}

for (const [label, allowScripts, execution] of [
  ["approved", { "policy-script@1.0.0": true }, true],
  ["denied", { "policy-script": false }, false],
] as const) {
  test(`${label} dependency scripts follow the repository policy`, async () => {
    const cwd = scriptFixture(allowScripts);
    await lock(cwd);
    const before = readFileSync(path.join(cwd, "package-lock.json"), "utf8");
    expectSuccess(await registry.npm(cwd, ["ci"]));
    assert.equal(registry.marker(cwd), execution);
    assert.equal(readFileSync(path.join(cwd, "package-lock.json"), "utf8"), before);
  });
}

test("unreviewed scripts fail for the policy reason before execution", async () => {
  const cwd = scriptFixture();
  await lock(cwd);
  const result = await registry.npm(cwd, ["ci"]);
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /ESTRICTALLOWSCRIPTS/u);
  assert.equal(registry.marker(cwd), false);
  assert.ok(registry.requests.includes("/policy-script"));
  // Same registry and artifact succeed when reviewed, ruling out setup/network failure.
  writeFileSync(
    path.join(cwd, "package.json"),
    JSON.stringify({
      name: "consumer",
      version: "1.0.0",
      dependencies: { "policy-script": "1.0.0" },
      allowScripts: { "policy-script@1.0.0": true },
    }),
  );
  expectSuccess(await registry.npm(cwd, ["ci"]));
  assert.equal(registry.marker(cwd), true);
});

test("a version approval does not silently approve the next version", async () => {
  const cwd = registry.fixture({
    dependencies: { "policy-script": "1.0.1" },
    allowScripts: { "policy-script@1.0.0": true },
  });
  await lock(cwd, ["--min-release-age=0"]);
  const result = await registry.npm(cwd, ["ci"]);
  assert.match(result.stderr, /ESTRICTALLOWSCRIPTS/u);
  assert.notEqual(result.code, 0);
  assert.equal(registry.marker(cwd), false);
});

test("script-free and incompatible optional dependencies require no approval", async () => {
  const cwd = registry.fixture({
    dependencies: { "policy-plain": "1.0.0" },
    optionalDependencies: { "policy-incompatible": "1.0.0" },
  });
  await lock(cwd);
  expectSuccess(await registry.npm(cwd, ["ci"]));
  assert.equal(registry.lockedVersion(cwd), "1.0.0");
  assert.equal(existsSync(path.join(cwd, "node_modules/policy-incompatible")), false);
});

test("manifest/lockfile mismatch fails without replacing the lockfile", async () => {
  const cwd = registry.fixture({ dependencies: { "policy-plain": "1.0.0" } });
  await lock(cwd);
  const before = readFileSync(path.join(cwd, "package-lock.json"), "utf8");
  writeFileSync(
    path.join(cwd, "package.json"),
    JSON.stringify({ name: "consumer", version: "1.0.0", dependencies: { "policy-plain": "1.0.1" } }),
  );
  const result = await registry.npm(cwd, ["ci", "--min-release-age=0"]);
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /EUSAGE/u);
  assert.match(result.stderr, /Invalid: lock file/u);
  assert.equal(readFileSync(path.join(cwd, "package-lock.json"), "utf8"), before);
});

test("fresh lockfile-only range resolution excludes too-recent versions", async () => {
  const cwd = registry.fixture({ dependencies: { "policy-plain": "^1.0.0" } });
  await lock(cwd);
  assert.equal(registry.lockedVersion(cwd), "1.0.0");
});

for (const spec of ["1.0.1", "^1.0.1"]) {
  test(`fresh lockfile-only ${spec} fails when no age-eligible version satisfies it`, async () => {
    const cwd = registry.fixture({ dependencies: { "policy-plain": spec } });
    const result = await registry.npm(cwd, ["install", "--package-lock-only", "--ignore-scripts"]);
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /ETARGET/u);
    assert.equal(existsSync(path.join(cwd, "package-lock.json")), false);
  });
}

for (const spec of ["1.0.1", "^1.0.0"]) {
  test(`fresh registry Kit ${spec} installs while its third-party transitives remain age-filtered`, async () => {
    const cwd = registry.fixture({
      dependencies: { "@narumitw/pi-tui-kit": spec },
      allowScripts: { "policy-script@1.0.0": true },
    });
    expectSuccess(await registry.npm(cwd, ["install"]));
    assert.equal(registry.lockedVersion(cwd, "@narumitw/pi-tui-kit"), "1.0.1");
    assert.equal(registry.lockedVersion(cwd, "policy-plain"), "1.0.0");
    assert.equal(registry.lockedVersion(cwd, "policy-script"), "1.0.0");
    assert.equal(registry.marker(cwd), true);
    assert.ok(registry.requests.includes("/@narumitw/pi-tui-kit/-/pi-tui-kit-1.0.1.tgz"));
    const installed = JSON.parse(
      readFileSync(path.join(cwd, "node_modules/@narumitw/pi-tui-kit/package.json"), "utf8"),
    );
    assert.equal(installed.version, "1.0.1");
  });
}

for (const name of piScopePackages) {
  test(`fresh ${name} resolves while its non-exempt dependency stays age-filtered`, async () => {
    const cwd = registry.fixture({ dependencies: { [name]: "1.0.1" } });
    await lock(cwd);
    assert.equal(registry.lockedVersion(cwd, name), "1.0.1");
    assert.equal(registry.lockedVersion(cwd, "policy-plain"), "1.0.0");
  });
}

test("a recent non-exempt release artifact can be verified by URL without weakening age selection", async () => {
  const cwd = registry.fixture();
  const spec = "policy-plain@1.0.1";
  const named = await registry.npm(cwd, ["pack", spec, "--ignore-scripts", "--json"]);
  assert.notEqual(named.code, 0);
  assert.match(named.stderr, /ETARGET/u);
  const metadata = await registry.npm(cwd, ["view", spec, "dist.tarball", "--json"]);
  expectSuccess(metadata);
  const url = JSON.parse(metadata.stdout) as string;
  assert.ok(url.startsWith(registry.registry));
  const packed = await registry.npm(cwd, [
    "pack",
    url,
    "--ignore-scripts",
    "--json",
    "--cache",
    path.join(cwd, "fresh-cache"),
    "--pack-destination",
    cwd,
  ]);
  expectSuccess(packed);
  const [artifact] = JSON.parse(packed.stdout) as { id: string; filename: string }[];
  assert.ok(artifact);
  assert.equal(artifact.id, spec);
  assert.ok(existsSync(path.join(cwd, artifact.filename)));
  writeFileSync(
    path.join(cwd, "package.json"),
    JSON.stringify({ name: "consumer", version: "1.0.0", dependencies: { "policy-plain": "1.0.1" } }),
  );
  const install = await registry.npm(cwd, ["install", "--package-lock-only", "--ignore-scripts"]);
  assert.notEqual(install.code, 0);
  assert.match(install.stderr, /ETARGET/u);
});

test("the Kit age exception does not approve unreviewed transitive scripts", async () => {
  const cwd = registry.fixture({ dependencies: { "@narumitw/pi-tui-kit": "1.0.1" } });
  await lock(cwd);
  const result = await registry.npm(cwd, ["ci"]);
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /ESTRICTALLOWSCRIPTS/u);
  assert.equal(registry.lockedVersion(cwd, "@narumitw/pi-tui-kit"), "1.0.1");
  assert.equal(registry.marker(cwd), false);
});

test("the Pi scope age exception does not approve install scripts", async () => {
  const name = "@earendil-works/policy-script";
  const cwd = registry.fixture({ dependencies: { [name]: "1.0.1" } });
  await lock(cwd);
  const result = await registry.npm(cwd, ["ci"]);
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /ESTRICTALLOWSCRIPTS/u);
  assert.equal(registry.lockedVersion(cwd, name), "1.0.1");
  assert.equal(registry.marker(cwd, name), false);
});

for (const [name, spec] of [
  ["@earendil-works-other/policy-plain", "1.0.1"],
  ["@narumitw/policy-plain", "1.0.1"],
  ["@earendil-works/alias", "npm:policy-plain@1.0.1"],
  ["@narumitw/pi-tui-kit", "npm:policy-plain@1.0.1"],
]) {
  test(`the age exceptions do not exempt ${name}@${spec}`, async () => {
    const cwd = registry.fixture({ dependencies: { [name]: spec } });
    const result = await registry.npm(cwd, ["install", "--package-lock-only", "--ignore-scripts"]);
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /ETARGET/u);
    assert.equal(existsSync(path.join(cwd, "package-lock.json")), false);
  });
}

for (const name of ["@narumitw/pi-tui-kit", "@earendil-works/policy-plain"]) {
  test(`the age exception for ${name} follows the registry identity through an alias`, async () => {
    const cwd = registry.fixture({ dependencies: { "policy-alias": `npm:${name}@1.0.1` } });
    await lock(cwd);
    assert.equal(registry.lockedVersion(cwd, "policy-alias"), "1.0.1");
    assert.equal(registry.lockedVersion(cwd, "policy-plain"), "1.0.0");
  });
}

test("age filtering does not audit a young existing lock during maintenance or ci", async () => {
  const cwd = registry.fixture({ dependencies: { "policy-plain": "1.0.1" } });
  await lock(cwd, ["--min-release-age=0"]);
  await lock(cwd);
  expectSuccess(await registry.npm(cwd, ["ci"]));
  assert.equal(registry.lockedVersion(cwd), "1.0.1");
});

function preflightFixture() {
  const cwd = registry.fixture({ allowScripts: { "policy-script": false } });
  mkdirSync(path.join(cwd, "scripts"));
  copyFileSync(path.join(repositoryRoot, "scripts/npm-invocation.mjs"), path.join(cwd, "scripts/npm-invocation.mjs"));
  // Exercise policy checks with the test runtime, not the repository's CI pins.
  // The version guards remain active and are tested with explicit mismatches below.
  const script = readFileSync(path.join(repositoryRoot, "scripts/check-install-policy.mjs"), "utf8");
  const npmPin = /const expectedNpm = "[^"]+";/u;
  assert.match(script, npmPin);
  writeFileSync(
    path.join(cwd, "scripts/check-install-policy.mjs"),
    script.replace(npmPin, `const expectedNpm = ${JSON.stringify(npmVersion)};`),
  );
  writeFileSync(path.join(cwd, ".node-version"), `${process.versions.node}\n`);
  return cwd;
}

for (const [key, value] of [
  ["strict_allow_scripts", "false"],
  ["min_release_age", "0"],
  ["ignore_scripts", "true"],
  ["dangerously_allow_all_scripts", "true"],
  ["min_release_age_exclude", "policy-plain"],
  ["before", "2099-01-01"],
  ["allow_scripts", "policy-script"],
  ["allow-scripts", "policy-script"],
  ["ALLOW_SCRIPTS", "policy-script"],
]) {
  test(`preflight rejects effective npm_config_${key} override`, async () => {
    const cwd = preflightFixture();
    const result = await registry.command(cwd, ["scripts/check-install-policy.mjs"], { [`npm_config_${key}`]: value });
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /Unexpected npm|environment override/u);
  });
}

for (const exclusion of [
  "@narumitw/other",
  "@narumitw/*",
  "@earendil-works/*",
  "*",
  "**",
  "@narumitw/pi-tui-*",
  "@narumitw/pi-tui-kit,policy-plain",
  "@narumitw/pi-tui-kit,@earendil-works/pi-ai",
]) {
  test(`preflight rejects replacement age exclusion ${JSON.stringify(exclusion)}`, async () => {
    const cwd = preflightFixture();
    const result = await registry.command(cwd, ["scripts/check-install-policy.mjs"], {
      npm_config_min_release_age_exclude: exclusion,
    });
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /Unexpected npm min-release-age-exclude/u);
  });
}

for (const [label, exclusion] of [
  ["missing", ""],
  ["additional", "min-release-age-exclude[]=policy-plain\n"],
]) {
  test(`preflight rejects ${label} project age exclusions`, async () => {
    const cwd = preflightFixture();
    const npmrc = path.join(cwd, ".npmrc");
    const policy = readFileSync(npmrc, "utf8");
    writeFileSync(
      npmrc,
      exclusion ? policy + exclusion : policy.replace("min-release-age-exclude[]=@earendil-works/*\n", ""),
    );
    const result = await registry.command(cwd, ["scripts/check-install-policy.mjs"]);
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /Unexpected npm min-release-age-exclude/u);
  });
}

for (const [label, exclusion] of [
  ["empty", ""],
  ["exact list", "@narumitw/pi-tui-kit,@earendil-works/*"],
]) {
  test(`preflight accepts unchanged effective age policy with ${label} env exclusion`, async () => {
    const cwd = preflightFixture();
    // npm ignores empty env values and splits comma-separated entries into package names.
    expectSuccess(
      await registry.command(cwd, ["scripts/check-install-policy.mjs"], {
        npm_config_min_release_age_exclude: exclusion,
      }),
    );
  });
}

test("preflight accepts the validated baseline and ignored lower-priority allow-scripts", async () => {
  const cwd = preflightFixture();
  writeFileSync(path.join(registry.root, "user.npmrc"), "allow-scripts=policy-script\n");
  try {
    expectSuccess(await registry.command(cwd, ["scripts/check-install-policy.mjs"]));
    const manifest = {
      name: "consumer",
      version: "1.0.0",
      dependencies: { "policy-script": "1.0.0" },
      allowScripts: { "policy-script": false },
    };
    writeFileSync(path.join(cwd, "package.json"), JSON.stringify(manifest));
    await lock(cwd);
    expectSuccess(await registry.npm(cwd, ["ci"]));
    assert.equal(registry.marker(cwd), false);
  } finally {
    writeFileSync(path.join(registry.root, "user.npmrc"), "");
  }
});

function preflightWithNpmCli(source: string) {
  const cwd = preflightFixture();
  const cli = path.join(cwd, "fixture-npm.mjs");
  writeFileSync(cli, source);
  return registry.command(cwd, ["scripts/check-install-policy.mjs"], { npm_execpath: cli });
}

test("preflight fails on an unexpected npm version without logging configuration", async () => {
  const result = await preflightWithNpmCli("console.log('0.0.0');\n");
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /bundled npm/u);
  assert.equal(result.stdout, "");
});

test("preflight refuses unreadable npm policy without leaking command output", async () => {
  const result = await preflightWithNpmCli(`
if (process.argv.includes('--version')) console.log(${JSON.stringify(npmVersion)});
else { console.error('fixture-secret-do-not-log'); process.exitCode = 1; }
`);
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /Could not read npm installation policy/u);
  assert.doesNotMatch(result.stdout + result.stderr, /fixture-secret-do-not-log/u);
});

test("preflight rejects mismatched Node and command-line overrides", async () => {
  const cwd = preflightFixture();
  writeFileSync(path.join(cwd, ".node-version"), "0.0.0\n");
  const nodeMismatch = await registry.command(cwd, ["scripts/check-install-policy.mjs"]);
  assert.notEqual(nodeMismatch.code, 0);
  assert.match(nodeMismatch.stderr, /Use Node.js from \.node-version/u);
  assert.equal(nodeMismatch.stdout, "");
  const result = await registry.command(cwd, ["scripts/check-install-policy.mjs", "--ignore-scripts"]);
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /command-line overrides/u);
});

test("version-packages retains age filtering in its actual lockfile-only command", async () => {
  const manifest = JSON.parse(readFileSync(path.join(repositoryRoot, "package.json"), "utf8")) as {
    scripts: Record<string, string>;
  };
  const command = manifest.scripts["version-packages"]?.split(" && ")[1];
  assert.equal(command, "npm install --package-lock-only --ignore-scripts");
  const cwd = registry.fixture({ dependencies: { "policy-plain": "1.0.1" } });
  const result = await registry.npm(cwd, command.split(" ").slice(1));
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /ETARGET/u);
});

test("dependency updater fails on a too-recent exact proposal and leaves recoverable edits", async () => {
  const cwd = registry.fixture({ dependencies: { "policy-plain": "1.0.0" } });
  await lock(cwd);
  mkdirSync(path.join(cwd, "node_modules/.bin"), { recursive: true });
  const ncu = path.join(cwd, "node_modules/.bin/npm-check-updates");
  writeFileSync(
    ncu,
    `#!/usr/bin/env node
const fs = require('node:fs');
const manifest = JSON.parse(fs.readFileSync('package.json'));
manifest.dependencies['policy-plain'] = '1.0.1';
fs.writeFileSync('package.json', JSON.stringify(manifest));
fs.writeFileSync('node_modules/proposal-args.json', JSON.stringify(process.argv.slice(2)));
`,
  );
  chmodSync(ncu, 0o755);
  writeFileSync(path.join(cwd, ".gitignore"), "node_modules/\n");
  const git = (args: string[]) => execFileSync("git", args, { cwd, env: registry.env, stdio: "pipe" });
  git(["init", "-q"]);
  git(["add", "package.json", "package-lock.json", ".npmrc", ".gitignore"]);
  git([
    "-c",
    "commit.gpgsign=false",
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.com",
    "commit",
    "-qm",
    "fixture",
  ]);
  const before = readFileSync(path.join(cwd, "package-lock.json"), "utf8");
  const result = await registry.command(cwd, [path.join(repositoryRoot, "scripts/run-dependency-update.mjs"), "lock"]);
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /ETARGET/u);
  assert.deepEqual(JSON.parse(readFileSync(path.join(cwd, "node_modules/proposal-args.json"), "utf8")), [
    "--workspaces",
    "--root",
    "-u",
  ]);
  assert.equal(JSON.parse(readFileSync(path.join(cwd, "package.json"), "utf8")).dependencies["policy-plain"], "1.0.1");
  assert.equal(readFileSync(path.join(cwd, "package-lock.json"), "utf8"), before);
});
