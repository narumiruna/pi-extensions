import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { test } from "vitest";
import { createMockContext } from "../../../test/support.js";
import { executeCommand } from "../src/commands/command-execution.js";
import { localConfigPath } from "../src/engine/settings/config-file.js";
import { createSyncLoaders } from "../src/sync/sync-loaders.js";
import { describeManagerState } from "../src/ui/manager-state.js";
import { showSetupSwitcher } from "../src/ui/setup/setup-switcher.js";
import { showSyncSetups } from "../src/ui/sync-setups-ui.js";
import { v3S3Settings, withTempHome } from "./helpers.js";

for (const agentMode of [false, true])
  test(`saved continuous preference with agentMode=${agentMode} is clear in status, help, and setup reviews`, async () =>
    withTempHome(async (agentDir) => {
      await fs.mkdir(agentDir, { recursive: true });
      const settings = v3S3Settings();
      Object.assign(settings.syncSetups.home.sync, { agentMode, continuous: true });
      Object.assign(settings.syncSetups, {
        work: {
          ...settings.syncSetups.home,
          storage: { ...settings.syncSetups.home.storage, path: "work" },
        },
      });
      const before = JSON.stringify(settings);
      await fs.writeFile(localConfigPath(), before);
      const manager = await describeManagerState();
      let switchReview = "";
      const frames: string[] = [];
      const choices = ["home (current)", undefined, undefined];
      let customCalls = 0;
      const context = createMockContext({
        mode: "rpc",
        custom: async () => {
          customCalls++;
        },
        select: async (title: string) => {
          frames.push(title);
          return choices.shift();
        },
        confirm: async (title: string, body: string) => {
          switchReview = `${title}\n${body}`;
          return false;
        },
      });
      await executeCommand("help", context.ctx, undefined, createSyncLoaders({}));
      const switched = await showSetupSwitcher(context.ctx, async () => undefined, "work");
      await showSyncSetups(context.ctx, {
        add: async () => undefined,
        edit: async () => undefined,
        makeCurrent: async () => undefined,
        remove: async () => undefined,
      });
      const help = context.notifications.find((entry) => entry.message.startsWith("Usage:"))?.message ?? "";
      const detail = frames.find((frame) => frame.includes("Sync setup “home”")) ?? "";
      for (const review of [detail, switchReview]) {
        assert.match(review, /On startup: Off/u);
        assert.match(review, /On shutdown: Off \(legacy: push disabled\)/u);
        assert.doesNotMatch(review, /Autonomous sync|Continuous sync/u);
      }
      assert.doesNotMatch(manager.title, /Auto-apply:|Background sync:|Scheduler|Automatic requests|Accounting:/u);
      assert.ok(!manager.actions.includes("Retry refused model result…"));
      assert.match(help, /Autonomous sync and Continuous sync are retired/u);
      assert.match(help, /On startup: Off.*Check only.*Pull only.*never uploads.*Sync.*idle/u);
      assert.match(
        help,
        /On shutdown: Off.*Push only.*without replacing local files.*Sync.*other windows open.*skips unsafe writes/u,
      );
      assert.match(help, /only on quit, with or without sessions/u);
      assert.match(help, /Both default to Off/u);
      assert.match(help, /retry once at an idle event within the original 30-second startup budget/u);
      assert.match(help, /Manual Sync never queues approval.*retry Sync.*fresh plan/u);
      assert.doesNotMatch(help, /Manual Sync never queues approval.*\/sync diff/u);
      assert.match(help, /Older clients cannot read any setup.*version 10/u);
      assert.doesNotMatch(help, /Automatic sync:|Startup transfer:/u);
      assert.doesNotMatch([manager.title, help, detail, switchReview].join("\n"), /experimental|agent[ -]mode/i);
      assert.equal(switched, false);
      assert.equal(customCalls, 0);
      assert.equal(await fs.readFile(localConfigPath(), "utf8"), before);
    }));

for (const automatic of [false, true]) {
  for (const automaticTransfer of [false, true]) {
    test(`independent automation preferences: check=${automatic} transfer=${automaticTransfer}`, async () => {
      await withTempHome(async (agentDir) => {
        await fs.mkdir(agentDir, { recursive: true });
        const settings = v3S3Settings({ automatic });
        Object.assign(settings.syncSetups.home.sync, { automaticTransfer });
        await fs.writeFile(localConfigPath(), JSON.stringify(settings));
        const state = await describeManagerState();
        const startup = automaticTransfer ? "Sync" : automatic ? "Check only" : "Off";
        assert.ok(state.title.includes(`On startup: ${startup} · On shutdown: Off`));
        assert.doesNotMatch(state.title, /Auto-apply: On/);
      });
    });
  }
  for (const sessions of [false, true]) {
    test(`automatic=${automatic} sessions=${sessions}: manager and switch disclose shutdown scope`, async () => {
      await withTempHome(async (agentDir) => {
        await fs.mkdir(agentDir, { recursive: true });
        const settings = v3S3Settings({
          automatic,
          include: sessions ? ["settings.json", "sessions"] : ["settings.json"],
        });
        Object.assign(settings.syncSetups, {
          work: {
            ...settings.syncSetups.home,
            storage: { ...settings.syncSetups.home.storage, path: "work" },
          },
        });
        const bytes = JSON.stringify(settings);
        await fs.writeFile(localConfigPath(), bytes);
        const expected = `On shutdown: ${automatic && sessions ? "Push only" : "Off"} (legacy: ${automatic ? "push requires sessions" : "push disabled"})`;
        assert.ok((await describeManagerState()).title.includes(expected));
        let confirmation = "";
        const context = createMockContext({
          mode: "rpc",
          confirm: async (_title: string, body: string) => {
            confirmation = body;
            return false;
          },
        });
        assert.equal(
          await showSetupSwitcher(
            context.ctx,
            async () => {
              throw new Error("must not transfer");
            },
            "work",
          ),
          false,
        );
        assert.ok(confirmation.includes(expected));
        assert.equal(await fs.readFile(localConfigPath(), "utf8"), bytes);
      });
    });
  }
}

for (const stale of [false, true]) {
  test(`switch review shows explicit actions without sessions and checks the reviewed policy (stale=${stale})`, async () =>
    withTempHome(async (root) => {
      await fs.mkdir(root, { recursive: true });
      const settings = v3S3Settings();
      const work = {
        storage: { ...settings.syncSetups.home.storage, path: "work" },
        sync: { include: ["AGENTS.md"], onStartup: "pull", onShutdown: "push" },
      };
      const document = {
        ...settings,
        version: 10,
        onSwitch: "switch-only",
        syncSetups: { ...settings.syncSetups, work },
      };
      await fs.writeFile(localConfigPath(), JSON.stringify(document));
      const context = createMockContext({
        mode: "rpc",
        confirm: async (_title: string, body: string) => {
          assert.match(body, /Sessions: Off\s+On startup: Pull only\s+On shutdown: Push only/u);
          assert.doesNotMatch(body, /legacy|requires sessions/u);
          if (stale) {
            work.sync.onShutdown = "sync";
            await fs.writeFile(localConfigPath(), JSON.stringify(document));
          }
          return true;
        },
      });
      const routes: string[] = [];
      const result = await showSetupSwitcher(
        context.ctx,
        async (route) => {
          routes.push(route);
        },
        "work",
      );
      assert.equal(result, stale ? false : "switched");
      const manager = await describeManagerState();
      assert.equal(manager.configReview?.setupName, stale ? "home" : "work");
      if (stale) assert.match(context.notifications.at(-1)?.message ?? "", /changed.*reopen/u);
      else assert.match(manager.title, /On startup: Pull only · On shutdown: Push only/u);
      assert.deepEqual(routes, []);
    }));
}
