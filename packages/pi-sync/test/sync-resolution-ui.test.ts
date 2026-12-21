import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { initTheme } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { createTuiHarness } from "@narumitw/pi-tui-kit/testing";
import { test } from "vitest";
import { createMockContext } from "../../../test/support.js";
import { loadConfig, syncConfigReviewFingerprint, syncConfigReviewIdentity } from "../src/engine/settings/config.js";
import { localConfigPath } from "../src/engine/settings/config-file.js";
import { updateLocalConfig } from "../src/engine/settings/settings-store.js";
import { readStateForConfig, writeStateForConfig } from "../src/engine/state/sync-state-store.js";
import type { SyncDecision } from "../src/engine/sync/sync-decision.js";
import { dispatchManagerResult } from "../src/ui/manager-result-dispatcher.js";
import { showSyncManager } from "../src/ui/manager-ui.js";
import { showSyncResolution } from "../src/ui/sync-resolution-ui.js";
import { v3S3Settings, withTempHome } from "./helpers.js";

initTheme("dark", false);

for (const direction of ["push", "pull"] as const) {
  for (const outcome of ["applied", "decision-required"] as const) {
    test(`manager ${direction} with ${outcome} never opens a second review`, async () => {
      await withConfiguredDecision(async (decision) => {
        const label = direction === "push" ? "Push to remote" : "Pull from remote";
        const titles: string[] = [];
        const routes: string[] = [];
        const confirmations: string[] = [];
        const { ctx } = createMockContext({
          mode: "rpc",
          select: async (title: string) => {
            titles.push(title);
            return titles.length === 1 ? label : undefined;
          },
          confirm: async (title: string) => {
            confirmations.push(title);
            return false;
          },
        });
        await showSyncManager(ctx, async (route) => {
          routes.push(route);
          return outcome === "applied" ? { kind: "completed", outcome } : { kind: outcome, decision };
        });
        assert.deepEqual(routes, [direction]);
        assert.deepEqual(confirmations, []);
        assert.equal(titles.length, outcome === "applied" ? 1 : 2);
        for (const title of titles) assert.match(title, /^Manage sync\n/u);
      });
    });
  }
}

for (const outcome of ["decision", "selection"] as const)
  test(`manager conflict action dispatches ${outcome} instead of dropping the result`, async () => {
    await withConfiguredDecision(async (decision, configIdentity) => {
      await recordUnresolvedGroup();
      const choices = [
        "Review unresolved conflicts",
        ...(outcome === "decision" ? ["Keep local content and replace remote…"] : []),
      ];
      const routes: string[] = [];
      const titles: string[] = [];
      const context = createMockContext({
        hasUI: true,
        mode: "rpc",
        select: async (title: string) => {
          titles.push(title);
          return choices.shift();
        },
      });
      const fingerprints: Array<string | undefined> = [];
      await showSyncManager(context.ctx, async (route, _signal, _commit, _target, _dialog, _retry, fingerprint) => {
        routes.push(route);
        fingerprints.push(fingerprint?.fingerprint);
        if (route !== "conflicts") return { kind: "completed", outcome: "applied" };
        if (outcome === "selection")
          return {
            kind: "remote-selection-required",
            decision: {
              setupName: "home",
              configIdentity,
              localInclude: ["settings.json"],
              remoteInclude: ["settings.json", "models.json"],
            },
          };
        return { kind: "decision-required", decision };
      });
      assert.deepEqual(routes, outcome === "decision" ? ["conflicts", "push --force"] : ["conflicts"]);
      assert.deepEqual(
        fingerprints,
        routes.map(() => undefined),
      );
      if (outcome === "selection")
        assert.ok(context.notifications.some((item) => item.message.includes("models.json")));
      if (outcome === "decision") assert.equal(titles.length, 2);
    });
  });
test("cancelled conflict decision keeps the manager usable without forcing a direction", async () => {
  await withConfiguredDecision(async (decision) => {
    await recordUnresolvedGroup();
    const choices: Array<string | undefined> = [
      "Review unresolved conflicts",
      undefined,
      undefined,
      undefined,
      undefined,
    ];
    const titles: string[] = [];
    const routes: string[] = [];
    const { ctx } = createMockContext({
      hasUI: true,
      mode: "rpc",
      select: async (title: string) => {
        titles.push(title);
        return choices.shift();
      },
    });
    await showSyncManager(ctx, async (route) => {
      routes.push(route);
      return { kind: "decision-required", decision };
    });
    assert.deepEqual(routes, ["conflicts"]);
    assert.ok(titles.some((title) => title.includes("Resolve sync conflict")));
    assert.ok(titles.filter((title) => title.includes("Manage sync")).length >= 2);
  });
});

test("resolution reviews exact differences and invokes local-wins push through the captured setup", async () => {
  await withConfiguredDecision(async (decision) => {
    const tui = createTuiHarness({ width: 60, rows: 18 });
    const { ctx } = createMockContext({ hasUI: true, mode: "tui", custom: tui.custom });
    const routes: Array<{ route: string; target?: string; signal?: AbortSignal }> = [];
    let releaseRoute: () => void = () => undefined;
    const routeGate = new Promise<void>((resolve) => {
      releaseRoute = resolve;
    });
    const running = showSyncResolution(ctx, decision, async (route, signal, _onCommit, target) => {
      routes.push({ route, target, signal });
      await routeGate;
      return { kind: "completed" };
    });

    await tui.waitForOpen();
    for (const width of [32, 60, 100]) {
      const frame = tui.render(width);
      assert.ok(frame.every((line) => visibleWidth(line) <= width));
      assert.match(frame.join("\n"), /Resolve sync conflict/u);
      assert.equal(frame.join("\n").includes("\u001b]8"), false);
    }
    tui.press("tui.select.confirm");
    await tui.waitForOpen();
    const reviewFrame = tui.render().join("\n");
    assert.match(reviewFrame, /Different: settings\.json/u);
    assert.equal(reviewFrame.includes("\u001b]8"), false);
    tui.press("tui.select.cancel");
    await tui.waitForOpen();
    assert.match(tui.render().join("\n"), /Review differences \(recommended\)/u);
    tui.press("tui.select.down");
    tui.press("tui.select.confirm");
    await tui.waitForOpen();
    assert.match(tui.render().join("\n"), /Preparing local-wins push preview/u);
    assert.deepEqual(
      routes.map(({ route, target }) => ({ route, target })),
      [{ route: "push --force", target: "home" }],
    );
    releaseRoute();
    const result = await running;
    assert.deepEqual(result, { kind: "resolved", direction: "push" });
  });
});

for (const [width, rows] of [
  [32, 18],
  [80, 24],
] as const) {
  test(`first-sync review offers a way back to the initial source choices at ${width}x${rows}`, async () => {
    await withConfiguredDecision(async (base) => {
      const decision: SyncDecision = {
        ...base,
        kind: "first-sync-settings-diverged",
        review: "Different: settings.json",
      };
      const key = (action: string) => (action === "tui.select.confirm" ? "x" : undefined);
      const tui = createTuiHarness({
        width,
        rows,
        keybindings: {
          matches: (input, action) => input === key(action),
          getKeys: (action) => (action === "tui.select.confirm" ? ["x"] : []),
        },
      });
      const { ctx } = createMockContext({ mode: "tui", hasUI: true, custom: tui.custom });
      let routes = 0;
      const running = showSyncResolution(ctx, decision, async () => {
        routes += 1;
        return { kind: "completed" };
      });
      try {
        await tui.waitForOpen();
        tui.send("x");
        await tui.waitForOpen();
        const review = tui.render();
        assert.ok(review.every((line) => visibleWidth(line) <= width));
        assert.match(review.join(" "), /Different: settings\.json/u);
        assert.match(review.join(" "), /x Choose initial source/u);
        tui.send("x");
        await tui.waitForOpen();
        const choices = tui.render().join("\n");
        assert.match(choices, /Use local as initial source/u);
        assert.match(choices, /Use remote as initial sourc/u);
        assert.equal(routes, 0);
        tui.press("ctrl+c");
        assert.deepEqual(await running, { kind: "closed" });
      } finally {
        tui.dispose();
        await running;
      }
    });
  });
}

test("RPC first-sync review returns to the source choices without allowing a transfer from the preview", async () => {
  await withConfiguredDecision(async (base) => {
    const decision: SyncDecision = {
      ...base,
      kind: "first-sync-settings-diverged",
      review: "Different: settings.json",
    };
    const choices = ["Review differences (recommended)", "Choose initial source", "Back"];
    const menus: string[][] = [];
    const { ctx } = createMockContext({
      mode: "rpc",
      select: async (_title: string, items: string[]) => {
        menus.push(items);
        return choices.shift();
      },
    });
    const routes: string[] = [];
    const result = await showSyncResolution(ctx, decision, async (route) => {
      routes.push(route);
      return { kind: "completed" };
    });
    assert.deepEqual(routes, []);
    assert.deepEqual(result, { kind: "back" });
    assert.ok(menus[1]?.includes("Choose initial source"));
    assert.ok(menus[2]?.includes("Use local as initial source…"));
    assert.ok(menus[2]?.includes("Use remote as initial source…"));
  });
});

test("cancelling a remote-wins preparation drains work and returns to resolution", async () => {
  await withConfiguredDecision(async (decision) => {
    const tui = createTuiHarness({ width: 60, rows: 18 });
    const { ctx, notifications } = createMockContext({
      hasUI: true,
      mode: "tui",
      custom: tui.custom,
    });
    let routeSignal: AbortSignal | undefined;
    let releaseRoute: () => void = () => undefined;
    const routeGate = new Promise<void>((resolve) => {
      releaseRoute = resolve;
    });
    const running = showSyncResolution(ctx, decision, async (_route, signal) => {
      routeSignal = signal;
      await routeGate;
      return { kind: "completed", outcome: "applied" };
    });

    await tui.waitForOpen();
    tui.press("tui.select.down");
    tui.press("tui.select.down");
    tui.press("tui.select.confirm");
    await tui.waitForOpen();
    tui.press("tui.select.cancel");
    assert.equal(routeSignal?.aborted, true);
    releaseRoute();
    await tui.waitForOpen();
    assert.match(tui.render().join("\n"), /Resolve sync conflict/u);
    assert.match(notifications.at(-1)?.message ?? "", /cancelled/u);
    tui.press("ctrl+c");
    assert.deepEqual(await running, { kind: "closed" });
  });
});

test("RPC resolution supports review and remote-empty recovery without custom TUI", async () => {
  await withConfiguredDecision(async (baseDecision) => {
    const decision: SyncDecision = {
      ...baseDecision,
      kind: "remote-empty",
      directions: ["push"],
      review: "Remote is empty.\nAdd: settings.json",
    };
    let resolutionVisits = 0;
    const routes: string[] = [];
    const { ctx } = createMockContext({
      hasUI: true,
      mode: "rpc",
      custom: async () => assert.fail("RPC must not open custom TUI"),
      select: async (title: string, options: string[]) => {
        if (title.startsWith("Remote is empty")) {
          resolutionVisits += 1;
          return resolutionVisits === 1 ? "Review differences (recommended)" : "Push local content…";
        }
        assert.match(title, /Add: settings\.json/u);
        assert.deepEqual(options, ["Back"]);
        return "Back";
      },
    });
    const result = await showSyncResolution(ctx, decision, async (route, signal) => {
      assert.equal(signal?.aborted, false);
      routes.push(route);
      return { kind: "completed" };
    });
    assert.deepEqual(routes, ["push --force"]);
    assert.deepEqual(result, { kind: "resolved", direction: "push" });
  });
});

test("cancelling the exact push confirmation returns to conflict resolution", async () => {
  await withConfiguredDecision(async (decision) => {
    const tui = createTuiHarness({ width: 60, rows: 18 });
    const { ctx } = createMockContext({ hasUI: true, mode: "tui", custom: tui.custom });
    let releaseRoute: () => void = () => undefined;
    const routeGate = new Promise<void>((resolve) => {
      releaseRoute = resolve;
    });
    const running = showSyncResolution(ctx, decision, async () => {
      await routeGate;
      return { kind: "completed", outcome: "cancelled" };
    });

    await tui.waitForOpen();
    tui.press("tui.select.down");
    tui.press("tui.select.confirm");
    await tui.waitForOpen();
    releaseRoute();
    await tui.waitForPending();
    await tui.waitForOpen();
    assert.match(tui.render().join("\n"), /Resolve sync conflict/u);
    tui.press("ctrl+c");
    assert.deepEqual(await running, { kind: "closed" });
  });
});

test("a repeated conflict refreshes resolution labels instead of closing", async () => {
  await withConfiguredDecision(async (decision) => {
    const tui = createTuiHarness({ width: 60, rows: 18 });
    const { ctx } = createMockContext({ hasUI: true, mode: "tui", custom: tui.custom });
    const refreshed: SyncDecision = {
      ...decision,
      kind: "first-sync-settings-diverged",
      directMessage: "Choose an initial source.",
    };
    let releaseRoute: () => void = () => undefined;
    const routeGate = new Promise<void>((resolve) => {
      releaseRoute = resolve;
    });
    const running = showSyncResolution(ctx, decision, async () => {
      await routeGate;
      return { kind: "decision-required", decision: refreshed };
    });

    await tui.waitForOpen();
    tui.press("tui.select.down");
    tui.press("tui.select.confirm");
    await tui.waitForOpen();
    releaseRoute();
    await tui.waitForPending();
    await tui.waitForOpen();
    assert.match(tui.render().join("\n"), /Use local as initial source/u);
    tui.press("ctrl+c");
    assert.deepEqual(await running, { kind: "closed" });
  });
});

test("resolution rejects a sync setup changed after review", async () => {
  await withConfiguredDecision(async (decision) => {
    const tui = createTuiHarness({ width: 60, rows: 18 });
    const { ctx, notifications } = createMockContext({
      hasUI: true,
      mode: "tui",
      custom: tui.custom,
    });
    let routeCalls = 0;
    const running = showSyncResolution(ctx, decision, async () => {
      routeCalls += 1;
      return { kind: "completed" };
    });

    await tui.waitForOpen();
    await updateLocalConfig((current) => {
      const home = current.syncSetups.home;
      assert.ok(!home.sync.scope);
      return {
        ...current,
        syncSetups: { ...current.syncSetups, home: { ...home, sync: { ...home.sync, include: [] } } },
      };
    });
    tui.press("tui.select.down");
    tui.press("tui.select.confirm");
    await tui.waitForOpen();
    assert.equal(routeCalls, 0);
    assert.match(notifications.at(-1)?.message ?? "", /changed while conflict resolution was open/u);
    assert.match(tui.render().join("\n"), /Resolve sync conflict/u);
    tui.press("ctrl+c");
    assert.deepEqual(await running, { kind: "closed" });
  });
});

test("session replacement aborts and drains a resolution operation", async () => {
  await withConfiguredDecision(async (decision) => {
    const owner = new AbortController();
    const tui = createTuiHarness({ width: 60, rows: 18 });
    const { ctx } = createMockContext({ hasUI: true, mode: "tui", custom: tui.custom });
    let routeSignal: AbortSignal | undefined;
    let releaseRoute: () => void = () => undefined;
    const routeGate = new Promise<void>((resolve) => {
      releaseRoute = resolve;
    });
    const running = showSyncResolution(
      ctx,
      decision,
      async (_route, signal) => {
        routeSignal = signal;
        await routeGate;
        return { kind: "completed" };
      },
      owner.signal,
    );

    await tui.waitForOpen();
    tui.press("tui.select.down");
    tui.press("tui.select.confirm");
    await tui.waitForOpen();
    owner.abort(new DOMException("Session replaced", "AbortError"));
    assert.equal(routeSignal?.aborted, true);
    releaseRoute();
    assert.deepEqual(await running, { kind: "stale" });
  });
});

test("repeated remote-selection decisions refresh through bounded manager dispatch", async () => {
  await withConfiguredDecision(async (_decision, selectionConfigIdentity) => {
    const tui = createTuiHarness({ width: 60, rows: 18 });
    const { ctx } = createMockContext({ hasUI: true, mode: "tui", custom: tui.custom });
    let routeCalls = 0;
    let releaseRoute: () => void = () => undefined;
    const routeGate = new Promise<void>((resolve) => {
      releaseRoute = resolve;
    });
    const running = dispatchManagerResult(
      ctx,
      {
        kind: "remote-selection-required",
        decision: {
          setupName: "home",
          configIdentity: selectionConfigIdentity,
          localInclude: ["settings.json"],
          remoteInclude: ["settings.json", "pi-starship.toml"],
        },
      },
      "sync",
      async (route, _signal, _onCommit, target) => {
        routeCalls += 1;
        assert.equal(route, "push --force");
        assert.equal(target, "home");
        await routeGate;
        return {
          kind: "remote-selection-required",
          decision: {
            setupName: "home",
            configIdentity: selectionConfigIdentity,
            localInclude: ["settings.json"],
            remoteInclude: ["settings.json", "models.json"],
          },
        };
      },
    );

    await tui.waitForOpen();
    tui.press("tui.select.down");
    tui.press("tui.select.down");
    tui.press("tui.select.confirm");
    await tui.waitForOpen();
    assert.equal(routeCalls, 1);
    releaseRoute();
    await tui.waitForPending();
    await tui.waitForOpen();
    assert.match(tui.render().join("\n"), /Synced content differs/u);
    tui.press("tui.select.confirm");
    await tui.waitForOpen();
    assert.match(tui.render().join("\n"), /models\.json/u);
    tui.press("tui.select.cancel");
    await tui.waitForOpen();
    tui.press("tui.select.cancel");
    assert.deepEqual(await running, { kind: "stay" });
  });
});

test("selection continuation hands a file-direction decision to existing resolution", async () => {
  await withConfiguredDecision(async (decision, selectionConfigIdentity) => {
    const tui = createTuiHarness({ width: 60, rows: 18 });
    const { ctx } = createMockContext({ hasUI: true, mode: "tui", custom: tui.custom });
    let routeCalls = 0;
    let releaseRoute: () => void = () => undefined;
    const routeGate = new Promise<void>((resolve) => {
      releaseRoute = resolve;
    });
    const running = dispatchManagerResult(
      ctx,
      {
        kind: "remote-selection-required",
        decision: {
          setupName: "home",
          configIdentity: selectionConfigIdentity,
          localInclude: ["settings.json"],
          remoteInclude: ["settings.json", "pi-starship.toml"],
        },
      },
      "pull",
      async () => {
        routeCalls += 1;
        await routeGate;
        return { kind: "decision-required", decision };
      },
    );

    await tui.waitForOpen();
    tui.press("tui.select.down");
    tui.press("tui.select.down");
    tui.press("tui.select.confirm");
    await tui.waitForOpen();
    assert.equal(routeCalls, 1);
    releaseRoute();
    await tui.waitForPending();
    await tui.waitForOpen();
    assert.match(tui.render().join("\n"), /Resolve sync conflict/u);
    tui.press("tui.select.cancel");
    assert.deepEqual(await running, { kind: "stay" });
  });
});

test("ordinary selection continuation failure is reported only by its route", async () => {
  await withConfiguredDecision(async (_decision, selectionConfigIdentity) => {
    const tui = createTuiHarness({ width: 60, rows: 18 });
    const { ctx, notifications } = createMockContext({
      hasUI: true,
      mode: "tui",
      custom: tui.custom,
    });
    let releaseRoute: () => void = () => undefined;
    const routeGate = new Promise<void>((resolve) => {
      releaseRoute = resolve;
    });
    const running = dispatchManagerResult(
      ctx,
      {
        kind: "remote-selection-required",
        decision: {
          setupName: "home",
          configIdentity: selectionConfigIdentity,
          localInclude: ["settings.json"],
          remoteInclude: ["settings.json", "pi-starship.toml"],
        },
      },
      "push",
      async () => {
        notifications.push({ message: "transport failed", level: "error" });
        await routeGate;
        return { kind: "failed" };
      },
    );

    await tui.waitForOpen();
    tui.press("tui.select.down");
    tui.press("tui.select.down");
    tui.press("tui.select.confirm");
    await tui.waitForOpen();
    assert.equal(notifications.length, 1);
    releaseRoute();
    await tui.waitForPending();
    await tui.waitForOpen();
    assert.match(tui.render().join("\n"), /Synced content differs/u);
    assert.deepEqual(
      notifications.map((item) => item.message),
      ["transport failed"],
    );
    tui.press("tui.select.cancel");
    assert.deepEqual(await running, { kind: "stay" });
  });
});

test("the main manager opens inline remote-selection recovery", async () => {
  await withConfiguredDecision(async (_decision, selectionConfigIdentity) => {
    const tui = createTuiHarness({ width: 60, rows: 18 });
    const { ctx } = createMockContext({ hasUI: true, mode: "tui", custom: tui.custom });
    let releaseRoute: () => void = () => undefined;
    const routeGate = new Promise<void>((resolve) => {
      releaseRoute = resolve;
    });
    const running = showSyncManager(ctx, async (route) => {
      assert.equal(route, "sync");
      await routeGate;
      return {
        kind: "remote-selection-required",
        decision: {
          setupName: "home",
          configIdentity: selectionConfigIdentity,
          localInclude: ["settings.json"],
          remoteInclude: ["settings.json", "pi-starship.toml"],
        },
      } as never;
    });

    await tui.waitForOpen();
    tui.press("tui.select.confirm");
    await tui.waitForOpen();
    releaseRoute();
    await tui.waitForPending();
    await tui.waitForOpen();
    assert.match(tui.render().join("\n"), /Synced content differs/u);
    tui.press("tui.select.cancel");
    await tui.waitForOpen();
    assert.match(tui.render().join("\n"), /Manage sync/u);
    tui.press("ctrl+c");
    await running;
  });
});

test("pending selection attention is the manager's first action and blocks Sync now", async () => {
  await withConfiguredDecision(async (_decision, selectionConfigIdentity) => {
    const attention = {
      decision: {
        setupName: "home",
        configIdentity: selectionConfigIdentity,
        localInclude: ["settings.json"],
        remoteInclude: ["settings.json", "pi-starship.toml"],
      },
      origin: "sync" as const,
      offered: true,
    };
    const tui = createTuiHarness({ width: 60, rows: 24 });
    const { ctx } = createMockContext({ hasUI: true, mode: "tui", custom: tui.custom });
    const running = showSyncManager(ctx, async () => ({ kind: "failed" }), undefined, {
      getAttention: () => attention,
    });

    await tui.waitForOpen();
    for (const width of [32, 60, 100]) {
      assert.ok(tui.render(width).every((line) => visibleWidth(line) <= width));
    }
    const frame = tui.render().join("\n");
    assert.match(frame, /Sync status: Review needed/u);
    assert.match(frame, /Review synced content \(recommended\)/u);
    tui.press("tui.select.down");
    assert.match(tui.render().join("\n"), /\[-\] Sync…/u);
    assert.match(tui.render().join("\n"), /Review first/u);
    tui.press("tui.select.up");
    tui.press("tui.select.confirm");
    await tui.waitForOpen();
    assert.match(tui.render().join("\n"), /Synced content differs/u);
    tui.press("tui.select.cancel");
    await tui.waitForOpen();
    assert.match(tui.render().join("\n"), /Manage sync/u);
    tui.press("ctrl+c");
    await running;
  });
});

test("attention for a non-current setup stays reviewable without blocking current Sync now", async () => {
  await withConfiguredDecision(async () => {
    await updateLocalConfig((settings) => ({
      ...settings,
      syncSetups: {
        ...settings.syncSetups,
        work: {
          storage: { connection: "r2", bucket: "pi-sync-test", path: "pi-sync/work" },
          sync: { include: ["settings.json"], automatic: false },
        },
      },
    }));
    const work = await loadConfig("work");
    const attention = {
      decision: {
        setupName: "work",
        configIdentity: syncConfigReviewFingerprint(work),
        localInclude: ["settings.json"],
        remoteInclude: ["settings.json", "models.json"],
      },
      origin: "pull" as const,
      offered: true,
    };
    const tui = createTuiHarness({ width: 80, rows: 24 });
    const { ctx } = createMockContext({ hasUI: true, mode: "tui", custom: tui.custom });
    let routeCalls = 0;
    let releaseRoute: () => void = () => undefined;
    const routeGate = new Promise<void>((resolve) => {
      releaseRoute = resolve;
    });
    const running = showSyncManager(
      ctx,
      async () => {
        routeCalls += 1;
        await routeGate;
        return { kind: "failed" };
      },
      undefined,
      {
        getAttention: () => attention,
      },
    );

    await tui.waitForOpen();
    const frame = tui.render().join("\n");
    assert.match(frame, /Manage sync · home/u);
    assert.match(frame, /Review needed for setup work/u);
    assert.match(frame, /Review synced content \(recommended\)/u);
    assert.match(frame, /Sync…/u);
    assert.doesNotMatch(frame, /\[-\] Sync…/u);
    tui.press("tui.select.down");
    tui.press("tui.select.confirm");
    await tui.waitForOpen();
    assert.equal(routeCalls, 1);
    releaseRoute();
    await tui.waitForPending();
    await tui.waitForOpen();
    tui.press("ctrl+c");
    await running;
  });
});

test("the main manager opens conflict recovery instead of ending at an error", async () => {
  await withConfiguredDecision(async (decision) => {
    const tui = createTuiHarness({ width: 60, rows: 18 });
    const { ctx } = createMockContext({ hasUI: true, mode: "tui", custom: tui.custom });
    let releaseRoute: () => void = () => undefined;
    const routeGate = new Promise<void>((resolve) => {
      releaseRoute = resolve;
    });
    const running = showSyncManager(ctx, async (route) => {
      assert.equal(route, "sync");
      await routeGate;
      return { kind: "decision-required", decision };
    });

    await tui.waitForOpen();
    tui.press("tui.select.confirm");
    await tui.waitForOpen();
    releaseRoute();
    await tui.waitForPending();
    await tui.waitForOpen();
    assert.match(tui.render().join("\n"), /Resolve sync conflict/u);
    tui.press("tui.select.cancel");
    await tui.waitForOpen();
    assert.match(tui.render().join("\n"), /Manage sync/u);
    tui.press("ctrl+c");
    await running;
  });
});

async function recordUnresolvedGroup() {
  const config = await loadConfig();
  await writeStateForConfig(config, {
    ...(await readStateForConfig(config)),
    unresolved: [{ paths: ["settings.json"], artifact: "fixture" }],
  });
}

async function withConfiguredDecision(run: (decision: SyncDecision, selectionConfigIdentity: string) => Promise<void>) {
  await withTempHome(async (agentDir) => {
    mkdirSync(agentDir, { recursive: true });
    writeFileSync(localConfigPath(), JSON.stringify(v3S3Settings()), { mode: 0o600 });
    const config = await loadConfig();
    await run(
      {
        kind: "both-changed",
        setupName: "home",
        configIdentity: syncConfigReviewIdentity(config),
        causes: { localChanged: true, remoteChanged: true, policyChanged: false },
        currentInclude: ["settings.json"],
        review: "Sync setup: home\n\nObserved differences:\nDifferent: settings.json\u001b]8;;bad",
        directions: ["push", "pull"],
        directMessage: "Both local and remote changed.",
      },
      syncConfigReviewFingerprint(config),
    );
  });
}
