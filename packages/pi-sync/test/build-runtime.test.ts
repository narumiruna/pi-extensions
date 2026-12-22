import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { glob, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { isBuiltin } from "node:module";
import { join, posix } from "node:path";
import { parse } from "@babel/parser";
import { DefaultResourceLoader, SettingsManager } from "@earendil-works/pi-coding-agent";
import { build } from "esbuild";
import { afterAll, describe, test } from "vitest";
import {
  type BuildMetadata,
  listFiles,
  registerRuntimeBuilderContract,
} from "../../../test/runtime-builder-contract.js";
import { bindMockToolLoadout, createMockContext } from "../../../test/support.js";
import { v3WebDavSettings } from "./data-fixtures.js";

const retiredExecution =
  /\/sync\/(?:agent-(?:candidate|plan|policy|request|refusal-retry|runner|store|sync)|resolver-stream|continuous-(?:errors|lease|record|storage|sync|watch)|package-merge|settings-merge)\.ts$/u;

const forbiddenEagerInputs = [
  "src/commands/command-handler.ts",
  "src/commands/command-execution.ts",
  "src/engine/backends/backend-factory.ts",
  "src/engine/debug-check.ts",
  "src/engine/debug-log.ts",
  "src/engine/snapshot/snapshot.ts",
  "src/engine/snapshot/snapshot-codec.ts",
  "src/engine/snapshot/snapshot-transaction.ts",
  "src/engine/state/sync-state-store.ts",
  "src/engine/merge/merged-sync.ts",
  "src/engine/sync/sync-mutations.ts",
  "src/engine/sync/sync-queries.ts",
  "src/engine/transfer/history.ts",
  "src/engine/transfer/pull.ts",
  "src/engine/transfer/push.ts",
  "src/engine/transfer/initial-sync.ts",
  "src/engine/transfer/sync-rollback.ts",
  "src/engine/planning/pull-plan.ts",
  "src/engine/planning/push-plan.ts",
  "src/engine/planning/initial-sync-plan.ts",
  "src/engine/planning/merge-plan.ts",
  "src/engine/snapshot/portable-snapshot.ts",
  "src/engine/snapshot/local-fields.ts",
  "src/engine/policy/portable-snapshot.ts",
  "src/engine/policy/merge-files.ts",
  "src/engine/recovery/merge-recovery.ts",
  "src/engine/recovery/merge-acceptance.ts",
  "src/engine/recovery/merge-journal.ts",
  "src/engine/recovery/publication-recovery.ts",
  "src/engine/transfer/publish.ts",
  "src/engine/sync/transfer-changes.ts",
  "src/ui/transfer-review.ts",
  "src/ui/merged-sync-summary.ts",
  "src/ui/merge-review.ts",
  "src/ui/history.ts",
  "src/ui/diff-review.ts",
  "src/ui/conflict-review.ts",
  "src/ui/query-reports.ts",
  "src/engine/sync/sync-operations.ts",
  "src/sync/debug-tool-execution.ts",
  "src/sync/local-diff-review.ts",
  "src/sync/setup-switch.ts",
  "src/sync/sync-operations.ts",
  "src/sync/sync-inspection.ts",
  "src/ui/manager-ui.ts",
  "src/ui/setup/setup-wizard.ts",
  "src/ui/setup/setup-switcher.ts",
  "src/ui/setup/setup-actions.ts",
  "src/ui/setup/s3-ui.ts",
  "src/ui/setup/setup-location-ui.ts",
  "src/ui/manager-result-dispatcher.ts",
  "src/ui/file-selection.ts",
  "src/ui/remote-selection-ui.ts",
];
const { packageRoot, loadBuilder } = registerRuntimeBuilderContract({
  packageId: "pi-sync",
  forbiddenEagerInputs,
  forbiddenEagerExternals: ["@narumitw/pi-tui-kit", "fast-xml-parser"],
  includeDynamicExternals: true,
});

const diffEntries = [
  "src/sync/sync-operations.ts",
  "src/sync/local-diff-review.ts",
  "src/ui/diff-review.ts",
  "src/engine/sync/sync-queries.ts",
  "src/ui/query-reports.ts",
];

function staticDependencies(graph: NonNullable<BuildMetadata["inputs"] | BuildMetadata["outputs"]>, entry: string) {
  const files = new Set([entry]);
  for (const file of files) {
    const node = graph[file];
    assert.ok(node, `Missing static dependency of ${entry}: ${file}`);
    for (const edge of node.imports ?? []) {
      if (!edge.external && edge.kind !== "dynamic-import") files.add(edge.path);
    }
  }
  return files;
}

function assertDiffDependency(entry: string, input: string) {
  assert.doesNotMatch(
    input,
    /^src\/engine\/(?:(?:transfer|merge)\/|sync\/(?:sync-mutations|sync-operations|merge-apply)\.ts$|snapshot\/(?:snapshot-apply|snapshot-transaction)\.ts$)/u,
    `Loading ${entry} for diff must not load ${input}`,
  );
}

test("source startup defers commands, menus and the engine; diff does not load transfers", async () => {
  const { metafile } = await build({
    absWorkingDir: packageRoot,
    entryPoints: ["src/index.ts"],
    bundle: true,
    format: "esm",
    platform: "node",
    packages: "external",
    metafile: true,
    write: false,
  });
  const eager = staticDependencies(metafile.inputs, "src/index.ts");
  for (const file of forbiddenEagerInputs) {
    assert.ok(metafile.inputs[file], `${file} missing from source graph`);
    assert.equal(eager.has(file), false, `${file} became eager`);
  }
  for (const file of Object.keys(metafile.inputs)) {
    assert.ok(!retiredExecution.test(file), `Retired module in source graph: ${file}`);
  }
  assertSourceBoundaries(metafile);
  for (const entry of diffEntries) {
    for (const input of staticDependencies(metafile.inputs, entry)) assertDiffDependency(entry, input);
  }
  assert.ok(
    metafile.inputs["src/sync/sync-operations.ts"]?.imports.some(
      (edge) => edge.kind === "dynamic-import" && edge.path === "src/engine/sync/sync-queries.ts",
    ),
    "RPC diff must load queries without the mutation entry point",
  );
});

test("generated Jiti files use declared imports and keep transfers out of diff", async () => {
  const builder = await loadBuilder();
  const root = await mkdtemp(join(packageRoot, ".pi-sync-build-test-"));
  try {
    const outputDirectory = join(root, "dist");
    const metadata = await builder.buildRuntime({ outputDirectory });
    const { outputs } = metadata;
    assert.ok(outputs);
    for (const entry of diffEntries) {
      const chunk: string | undefined = Object.keys(outputs).find((file) => outputs[file]?.entryPoint === entry);
      assert.ok(chunk, `Missing lazy diff entry: ${entry}`);
      for (const file of staticDependencies(outputs, chunk)) {
        for (const input of Object.keys(outputs[file]?.inputs ?? {})) assertDiffDependency(entry, input);
      }
    }
    const files = await listFiles(outputDirectory);
    assert.ok(files.includes("index.ts"));
    assert.ok(files.some((path) => path.startsWith("chunks/") && path.endsWith(".ts")));
    for (const file of files) assert.match(file, /^(?:index\.ts|chunks\/.+\.ts)(?:\.map)?$/u);
    const manifest = JSON.parse(await readFile(join(packageRoot, "package.json"), "utf8"));
    const declared = [...Object.keys(manifest.dependencies), ...Object.keys(manifest.peerDependencies)];
    for (const output of Object.values(metadata.outputs ?? {})) {
      for (const edge of output.imports ?? []) {
        if (!edge.external || isBuiltin(edge.path)) continue;
        assert.ok(
          declared.some((name) => edge.path === name || edge.path.startsWith(`${name}/`)),
          `undeclared runtime dependency: ${edge.path}`,
        );
      }
    }
    for (const name of [
      "agent-plan",
      "agent-runner",
      "resolver-stream",
      "continuous-sync",
      "continuous-watch",
      "continuous-lease",
    ]) {
      const invalid = structuredClone(metadata);
      const inputs = Object.values(invalid.outputs ?? {}).find((output) => output.inputs)?.inputs;
      assert.ok(inputs);
      inputs[`src/engine/sync/${name}.ts`] = {};
      assert.throws(() => builder.validateEagerGraph(invalid), /Retired execution module/u);
    }
    const missing = structuredClone(metadata);
    for (const output of Object.values(missing.outputs ?? {})) {
      if (output.inputs) delete output.inputs["src/engine/sync/sync-operations.ts"];
    }
    assert.throws(() => builder.validateEagerGraph(missing), /missing from build inputs/u);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

test("Pi loads the built package and runs the generated recovery and setup routes", async () => {
  const root = await mkdtemp(join(packageRoot, ".pi-sync-build-test-"));
  const agentDir = join(root, "agent");
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  try {
    await mkdir(agentDir);
    process.env.PI_CODING_AGENT_DIR = agentDir;
    const loader = new DefaultResourceLoader({
      cwd: root,
      agentDir,
      settingsManager: SettingsManager.inMemory({}),
      additionalExtensionPaths: [packageRoot],
    });
    await loader.reload();
    const loaded = loader.getExtensions();
    bindMockToolLoadout(loaded.runtime);
    assert.deepEqual(loaded.errors, []);
    assert.equal(loaded.extensions.length, 1);
    const extension = loaded.extensions[0];
    assert.ok(extension);
    const command = extension.commands.get("sync");
    assert.ok(command);
    const titles: string[] = [];
    const { ctx, statuses, notifications } = createMockContext({
      hasUI: true,
      mode: "tui",
      input: async (title: string) =>
        title.startsWith("Sync setup name") ? "default" : "https://account.r2.cloudflarestorage.com",
      select: async (title: string) => {
        titles.push(title);
        return title.startsWith("Set up sync") ? "Cloudflare R2" : "Cancel";
      },
    });
    const starts = extension.handlers.get("session_start");
    const shutdowns = extension.handlers.get("session_shutdown");
    async function shutdown(reason: "reload" | "quit") {
      for (const handler of shutdowns ?? []) await handler({ type: "session_shutdown", reason }, ctx);
    }
    try {
      assert.equal(starts?.length, 1);
      assert.equal(shutdowns?.length, 1);
      statuses.set("unrelated", "keep");
      const transaction = join(agentDir, "pi-sync/transactions/interrupted");
      const target = join(agentDir, "AGENTS.md");
      await mkdir(join(transaction, "before"), { recursive: true });
      await writeFile(join(transaction, "before/0"), "original instructions");
      await writeFile(target, "interrupted instructions");
      await writeFile(
        join(transaction, "journal.json"),
        JSON.stringify({
          version: 2,
          root: agentDir,
          entries: [
            {
              target,
              backupName: "0",
              kind: "file",
              beforeImage: `file:${createHash("sha256").update("original instructions").digest("hex")}`,
              afterImage: `file:${createHash("sha256").update("interrupted instructions").digest("hex")}`,
              postFiles: [],
            },
          ],
        }),
      );
      for (const reason of ["startup", "new"]) {
        statuses.set("sync", "stale");
        for (const handler of starts ?? []) await handler({ type: "session_start", reason }, ctx);
        assert.equal(statuses.get("sync"), undefined);
      }
      assert.equal(await readFile(target, "utf8"), "original instructions");
      await assert.rejects(readFile(join(transaction, "journal.json")), { code: "ENOENT" });
      await command.handler("init", ctx);
      assert.ok(
        titles.some(
          (title) =>
            title.startsWith("Choose storage location") && title.includes("./ stores snapshots at the bucket root"),
        ),
        titles.join("\n"),
      );
      await assert.rejects(readFile(join(agentDir, "pi-sync.json")), { code: "ENOENT" });
      statuses.set("sync", "stale");
      await shutdown("reload");
      assert.equal(statuses.get("sync"), undefined);
      await shutdown("quit");
      assert.equal(statuses.get("sync"), undefined);
      assert.equal(statuses.get("unrelated"), "keep");
      assert.deepEqual(notifications, [
        {
          level: "warning",
          message: "Recovered an interrupted local write. No new transfer ran; review the files before retrying.",
        },
      ]);
    } finally {
      try {
        await shutdown("quit");
      } finally {
        loaded.runtime.invalidate("generated setup smoke complete");
      }
    }
  } finally {
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
    await rm(root, { force: true, recursive: true });
  }
});

// Memoize prerequisites inside each selectable test, never in a longer setup hook.
describe("generated lazy background check", { concurrent: false, shuffle: false }, () => {
  let root: string;
  let agentDir: string;
  let fixtureReady: Promise<void> | undefined;
  let reloadReady: Promise<void> | undefined;
  let loaded: ReturnType<DefaultResourceLoader["getExtensions"]> | undefined;
  let backend: Server | undefined;
  const requested = Promise.withResolvers<void>();
  const responseClosed = Promise.withResolvers<void>();
  let requests = 0;
  let aborted = false;
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;

  function ensureFixture(): Promise<void> {
    fixtureReady ??= (async () => {
      const builder = await loadBuilder();
      root = await mkdtemp(join(packageRoot, ".pi-sync-build-test-"));
      agentDir = join(root, "agent");
      await builder.buildRuntime({ outputDirectory: join(root, "dist") });
      await mkdir(agentDir);
      const listener = createServer((_request, response) => {
        requests++;
        requested.resolve();
        response.on("close", () => {
          aborted = true;
          responseClosed.resolve();
        });
        // Leave the request pending until the foreground command stops it.
      });
      backend = listener;
      await new Promise<void>((resolve, reject) => {
        listener.once("error", reject);
        listener.listen(0, "127.0.0.1", resolve);
      });
      const address = listener.address();
      assert.ok(address && typeof address !== "string");
      const settings = v3WebDavSettings({ automatic: true });
      settings.storageConnections.dav.url = `http://127.0.0.1:${address.port}/dav`;
      await writeFile(join(agentDir, "pi-sync.json"), JSON.stringify(settings), { mode: 0o600 });
      await writeFile(join(agentDir, "settings.json"), "{}\n");
      process.env.PI_CODING_AGENT_DIR = agentDir;
    })();
    return fixtureReady;
  }

  test("builds the shared background-check fixture within the test budget", ensureFixture);

  afterAll(async () => {
    await fixtureReady?.catch(() => {});
    await reloadReady?.catch(() => {});
    loaded?.runtime.invalidate("generated background check smoke complete");
    if (backend) {
      const listener = backend;
      const closed = new Promise<void>((resolve) => listener.close(() => resolve()));
      listener.closeAllConnections();
      await closed;
    }
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
    if (root) await rm(root, { force: true, recursive: true });
  });

  async function ensureLoaded(signal: AbortSignal): Promise<void> {
    await ensureFixture();
    signal.throwIfAborted();
    reloadReady ??= (async () => {
      const loader = new DefaultResourceLoader({
        cwd: root,
        agentDir,
        settingsManager: SettingsManager.inMemory({}),
        additionalExtensionPaths: [join(root, "dist/index.ts")],
      });
      loaded = loader.getExtensions();
      await loader.reload();
      loaded = loader.getExtensions();
      bindMockToolLoadout(loaded.runtime);
      assert.deepEqual(loaded.errors, []);
      assert.equal(loaded.extensions.length, 1);
      assert.ok(loaded.extensions[0]?.commands.has("sync"));
    })();
    await reloadReady;
    signal.throwIfAborted();
  }

  test("loads the generated registration without starting a session", async ({ signal }) => {
    await ensureLoaded(signal);
    assert.equal(requests, 0);
  });

  test("accepts foreground help before the lazy remote check completes", async ({ signal, onTestFinished }) => {
    await ensureLoaded(signal);
    const extension = loaded?.extensions[0];
    assert.ok(extension);
    const command = extension.commands.get("sync");
    assert.ok(command);
    const context = createMockContext({ mode: "rpc" });
    const unblockWaits = () => {
      requested.resolve();
      responseClosed.resolve();
    };
    signal.addEventListener("abort", unblockWaits, { once: true });
    onTestFinished(async () => {
      signal.removeEventListener("abort", unblockWaits);
      for (const handler of extension.handlers.get("session_shutdown") ?? []) {
        await handler({ type: "session_shutdown", reason: "reload" }, context.ctx);
      }
    });
    for (const handler of extension.handlers.get("session_start") ?? []) {
      await handler({ type: "session_start", reason: "startup" }, context.ctx);
      signal.throwIfAborted();
    }
    await requested.promise;
    signal.throwIfAborted();
    assert.equal(aborted, false);
    await command.handler("help", context.ctx);
    signal.throwIfAborted();
    await responseClosed.promise;
    signal.throwIfAborted();
    assert.equal(aborted, true);
    assert.equal(requests, 1);
    assert.ok(context.notifications.some((notice) => notice.message.includes("/sync")));
    assert.ok(context.notifications.every((notice) => !/failed|skipped/iu.test(notice.message)));
  });
});

test("source boundary audit rejects backend UI imports and static cycles", () => {
  assert.throws(
    () =>
      assertSourceBoundaries({
        inputs: {
          "src/engine/backends/transport.ts": {
            imports: [{ path: "src/engine/ui/menu.ts", kind: "dynamic-import" }],
          },
        },
      }),
    /imports UI/u,
  );
  assert.throws(
    () =>
      assertSourceBoundaries({
        inputs: {
          "first.ts": { imports: [{ path: "second.ts", kind: "import-statement" }] },
          "second.ts": { imports: [{ path: "first.ts", kind: "import-statement" }] },
        },
      }),
    /static source import cycle/u,
  );
});

function assertImport(file: string, target: string) {
  if (file.startsWith("src/engine/")) {
    assert.ok(!file.startsWith("src/engine/ui/"), "UI implementation in engine");
    assert.doesNotMatch(
      target,
      /^(?:src\/(?:engine\/)?ui\/|@earendil-works\/pi-tui(?:\/|$)|@narumitw\/pi-tui-kit(?:\/|$))/u,
      `${file} imports UI: ${target}`,
    );
  }
  if (file.startsWith("src/engine/recovery/")) {
    assert.doesNotMatch(
      target,
      /^src\/engine\/(?:(?:transfer|merge)\/|sync\/(?:sync-mutations|sync-operations|sync-rollback|merged-sync|directional-action|session-push)\.ts$|backends\/backend-factory\.ts$)/u,
      `${file} depends on new transfers: ${target}`,
    );
  }
  if (!retiredExecution.test(file)) {
    assert.ok(!retiredExecution.test(target), `${file} imports retired execution: ${target}`);
  }
  if (file.startsWith("src/backends/")) {
    assert.equal(/^src\/(?:engine\/)?ui\//u.test(target), false, `${file} imports UI: ${target}`);
  }
  if (file.startsWith("src/engine/") && target.startsWith("src/")) {
    assert.ok(target.startsWith("src/engine/"), `${file} depends on runtime or another outer adapter: ${target}`);
  }
  if (file.startsWith("src/ui/")) {
    assert.doesNotMatch(
      target,
      /^src\/engine\/(?:(?:merge|transfer|recovery)\/|sync\/(?:sync-operations|sync-mutations|merge-apply|sync-queries)\.ts$|snapshot\/(?:snapshot-apply|snapshot-transaction)\.ts$)/u,
      `${file} bypasses transfer guards: ${target}`,
    );
  }
  assert.ok(!["src/sync.ts", "src/types.ts"].includes(target), `${file} depends on a compatibility entry: ${target}`);
  if (file.startsWith("src/engine/policy/")) {
    assert.ok(
      target.startsWith("src/engine/policy/") ||
        [
          "node:path",
          "node:crypto",
          "minimatch",
          "src/engine/paths.ts",
          "src/engine/snapshot/snapshot-types.ts",
          "src/engine/settings/retired-ignore-policy.ts",
        ].includes(target),
      `${file} imports non-policy code: ${target}`,
    );
  }
  if (/^src\/engine\/(?:backends|settings|state|snapshot)\//u.test(file)) {
    if (target.startsWith("src/engine/sync/")) {
      assert.ok(
        ["json-document", "session-merge", "text-merge", "signals", "sync-errors", "sync-error-guidance"].some(
          (name) => target === `src/engine/sync/${name}.ts`,
        ),
        `${file} imports orchestration: ${target}`,
      );
    }
    assert.doesNotMatch(
      target,
      /^src\/engine\/(?:merge|transfer|recovery|planning|ui)\//u,
      `${file} imports orchestration: ${target}`,
    );
  }
  if (file.startsWith("src/engine/planning/")) {
    assert.ok(
      target.startsWith("src/engine/planning/") || target.startsWith("src/engine/policy/"),
      `${file} imports non-decision code: ${target}`,
    );
  }
}

test("even type-only references cannot reconnect the resolver or scheduler", () => {
  for (const name of ["agent-request", "agent-plan", "resolver-stream", "continuous-sync", "continuous-watch"]) {
    assert.throws(
      () => checkDeclarations("src/engine/sync/sync-mutations.ts", `export type * from "./${name}.js";`),
      /imports retired execution/u,
    );
  }
});

test("planning accepts rules but rejects I/O, storage, and host access", () => {
  const file = "src/engine/planning/pull-plan.ts";
  assertImport(file, "src/engine/policy/selection.ts");
  for (const target of [
    "node:fs",
    "node:https",
    "src/engine/host.ts",
    "src/engine/backends/sync-backend.ts",
    "src/engine/transfer/pull.ts",
  ]) {
    assert.throws(() => assertImport(file, target), /non-decision code/u);
  }
});

test("shared policy cannot import the host, storage, operations or I/O", () => {
  const file = "src/engine/policy/selection.ts";
  assertImport(file, "src/engine/policy/directory.ts");
  for (const target of [
    "node:fs",
    "node:http",
    "src/engine/host.ts",
    "src/engine/state/lock.ts",
    "src/engine/sync/sync-mutations.ts",
  ]) {
    assert.throws(() => assertImport(file, target), /non-policy code/u);
  }
});

test("engine and storage cannot depend on outer runtime or operation orchestration", () => {
  for (const layer of ["settings", "backends", "snapshot", "state"]) {
    const file = `src/engine/${layer}/data.ts`;
    assertImport(file, "src/engine/policy/path-identity.ts");
    assert.throws(() => assertImport(file, "src/runtime/identity.ts"), /depends on runtime/u);
    for (const action of [
      "merge/merged-sync",
      "transfer/pull",
      "sync/sync-mutations",
      "planning/push-plan",
      "recovery/merge-recovery",
      "ui/menu",
    ]) {
      assert.throws(() => assertImport(file, `src/engine/${action}.ts`), /orchestration|imports UI/u);
    }
  }
});

test("journal completion can read the backend contract but cannot initiate a transfer", () => {
  const file = "src/engine/recovery/merge-recovery.ts";
  assertImport(file, "src/engine/backends/sync-backend.ts");
  for (const action of [
    "merge/merged-sync",
    "transfer/publish",
    "transfer/pull",
    "sync/sync-mutations",
    "sync/sync-operations",
    "backends/backend-factory",
  ]) {
    assert.throws(() => assertImport(file, `src/engine/${action}.ts`), /depends on new transfers/u);
  }
});

test("engine decisions cannot depend on UI or Pi widgets", () => {
  const file = "src/engine/transfer/pull.ts";
  for (const target of [
    "src/ui/sync-format.ts",
    "src/engine/ui/sync-status.ts",
    "@earendil-works/pi-tui",
    "@narumitw/pi-tui-kit/menu",
  ]) {
    assert.throws(() => assertImport(file, target), /imports UI/u);
  }
  for (const expression of ["ctx.ui.confirm()", "ctx?.ui.notify()", "ctx['ui'].select()", "const { ui } = ctx;"]) {
    assert.throws(() => checkDeclarations(file, expression), /accesses UI/u);
  }
});

const forwardingEntries = new Set([
  "src/index.ts",
  "src/sync.ts",
  "src/types.ts",
  "src/engine/sync/sync-operations.ts",
  "src/ui/attention-widget.ts",
]);

test("only documented entry points forward entire modules", () => {
  const entry = 'export { push } from "../engine/transfer/push.js";';
  assert.throws(() => checkDeclarations("src/sync/new-layer.ts", entry), /new forwarding layer/u);
  assert.throws(() => assertImport("src/commands/command.ts", "src/sync.ts"), /compatibility entry/u);
  assert.throws(() => assertImport("src/engine/state/lock.ts", "src/commands/command.ts"), /outer adapter/u);
  for (const name of [
    "transfer/push",
    "transfer/history",
    "merge/merged-sync",
    "recovery/merge-recovery",
    "sync/sync-mutations",
    "snapshot/snapshot-apply",
  ]) {
    assert.throws(() => assertImport("src/ui/menu.ts", `src/engine/${name}.ts`), /bypasses transfer guards/u);
  }
});

function checkDeclarations(file: string, source: string) {
  const { program } = parse(source, { sourceType: "module", plugins: ["typescript"] });
  function visit(node: unknown) {
    if (!node || typeof node !== "object") return;
    if (file.startsWith("src/engine/") && "type" in node) {
      const property = "property" in node ? node.property : "key" in node ? node.key : undefined;
      if (property && typeof property === "object") {
        const name = "name" in property ? property.name : "value" in property ? property.value : undefined;
        assert.notEqual(name, "ui", `${file} accesses UI directly`);
      }
    }
    if (
      "type" in node &&
      "source" in node &&
      node.source &&
      typeof node.source === "object" &&
      "value" in node.source &&
      typeof node.source.value === "string"
    ) {
      const specifier = node.source.value;
      const target = specifier.startsWith(".")
        ? posix.join(posix.dirname(file), specifier).replace(/\.js$/u, ".ts")
        : specifier;
      assertImport(file, target);
    }
    for (const value of Object.values(node)) visit(value);
  }
  visit(program);
  const onlyExports =
    program.body.length > 0 &&
    program.body.every(
      (node) => node.type === "ExportAllDeclaration" || (node.type === "ExportNamedDeclaration" && node.source),
    );
  if (onlyExports) assert.ok(forwardingEntries.has(file), `new forwarding layer: ${file}`);
}

test("source boundaries cover type imports, dynamic imports and re-exports outside the entry graph", async () => {
  for await (const file of glob("src/**/*.ts", { cwd: packageRoot })) {
    checkDeclarations(file.replaceAll("\\", "/"), await readFile(join(packageRoot, file), "utf8"));
  }
});

test.each([
  'import type { Menu } from "../../ui/menu.js";',
  'export { menu } from "../../ui/menu.js";',
  'export type * from "../../ui/menu.js";',
  'type Menu = import("../../ui/menu.js").Menu;',
  'const menu = import("../../ui/menu.js");',
])("a backend cannot use UI via %s", (source) => {
  assert.throws(() => checkDeclarations("src/engine/backends/example.ts", source), /imports UI/u);
});

function assertSourceBoundaries(metadata: BuildMetadata) {
  const inputs = metadata.inputs;
  assert.ok(inputs, "source graph must be available for boundary checks");
  const active = new Set<string>();
  const visited = new Set<string>();
  function visit(file: string) {
    assert.equal(active.has(file), false, `static source import cycle at ${file}`);
    if (visited.has(file)) return;
    active.add(file);
    for (const imported of inputs?.[file]?.imports ?? []) {
      assertImport(file, imported.path);
      if (imported.external) continue;
      if (imported.kind !== "dynamic-import") visit(imported.path);
    }
    active.delete(file);
    visited.add(file);
  }
  const commandPath = "src/commands/command-handler.ts";
  const foreground = new Set<string>();
  function visitForeground(file: string) {
    if (foreground.has(file)) return;
    foreground.add(file);
    for (const imported of inputs?.[file]?.imports ?? []) {
      if (imported.kind === "dynamic-import") continue;
      assert.equal(
        imported.external === true &&
          (imported.path === "@narumitw/pi-tui-kit" || imported.path.startsWith("@narumitw/pi-tui-kit/")),
        false,
        `Loading ${commandPath} must not load Kit through ${file}`,
      );
      if (!imported.external) visitForeground(imported.path);
    }
  }
  for (const file of Object.keys(inputs)) visit(file);
  assert.ok(inputs[commandPath]);
  visitForeground(commandPath);
}
