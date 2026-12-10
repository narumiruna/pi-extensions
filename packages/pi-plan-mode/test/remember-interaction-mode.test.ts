import assert from "node:assert/strict";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";
import { interactionContractFromMessage } from "../src/interaction-contract.js";
import { DISCUSSION_KEY_INPUT, DISCUSSION_QUESTIONS, withDiscussion } from "./discussion-support.js";

async function withSettingsPath(run: (settingsPath: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), "pi-plan-remember-mode-"));
  try {
    await run(join(directory, "pi-plan-mode.json"));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("a new session starts in the last mode saved by a manual switch by default", async () => {
  await withSettingsPath(async (settingsPath) => {
    await withDiscussion(
      async (f) => {
        await f.command("start");
        assert.equal(f.state().interactionMode, "questions");
        await assert.rejects(access(settingsPath), { code: "ENOENT" });
        await f.dispatch(DISCUSSION_KEY_INPUT);
        assert.equal(f.state().interactionMode, "discussion");
        await f.command("exit");
      },
      { settingsPath },
    );
    assert.deepEqual(JSON.parse(await readFile(settingsPath, "utf8")), { lastInteractionMode: "discussion" });

    await withDiscussion(
      async (f) => {
        await f.command("start");
        assert.equal(f.state().interactionMode, "discussion");
        const message = f.mock.sentMessages.at(-1)?.message;
        assert.equal(interactionContractFromMessage({ ...(message as object), role: "custom" }), "discussion");
        const question = await f.execute("plan_mode_question", "paused", { questions: DISCUSSION_QUESTIONS });
        assert.equal(question.details.reason, "questions_paused");

        await f.dispatch(DISCUSSION_KEY_INPUT);
        assert.equal(f.state().interactionMode, "questions");
        await f.command("exit");
      },
      { settingsPath },
    );

    assert.equal(JSON.parse(await readFile(settingsPath, "utf8")).lastInteractionMode, "questions");
    await withDiscussion(
      async (f) => {
        await f.command("start");
        assert.equal(f.state().interactionMode, "questions");
      },
      { settingsPath },
    );
  });
});

test("turning remembering back on in an active Plan saves its mode if no choice was saved", async () => {
  await withSettingsPath(async (settingsPath) => {
    const disabled = '{"rememberInteractionMode":false}\n';
    await writeFile(settingsPath, disabled);
    await withDiscussion(
      async (f) => {
        await f.command("start");
        await f.dispatch(DISCUSSION_KEY_INPUT);
        assert.equal(f.state().interactionMode, "discussion");
        assert.equal(await readFile(settingsPath, "utf8"), disabled);

        const settingsMenu = f.command("settings");
        try {
          await f.tui.waitForOpen();
          for (let index = 0; index < 8; index += 1) f.tui.press("tui.select.down");
          f.tui.press("tui.select.confirm");
          await f.tui.waitForPending();
          await f.tui.waitForOpen();
          assert.match(f.tui.render().join("\n"), /Remember interaction mode\s+on/u);
        } finally {
          f.tui.press("ctrl+c");
          await settingsMenu;
        }
        assert.deepEqual(JSON.parse(await readFile(settingsPath, "utf8")), {
          rememberInteractionMode: true,
          lastInteractionMode: "discussion",
        });
      },
      { settingsPath },
    );
  });
});

test("a restored workflow keeps its own mode and does not overwrite the saved choice", async () => {
  await withSettingsPath(async (settingsPath) => {
    const original = '{"lastInteractionMode":"discussion","otherSetting":true}\n';
    await writeFile(settingsPath, original);
    const branch = [
      {
        type: "custom",
        customType: "plan-mode-state",
        data: { enabled: true, awaitingAction: false, interactionMode: "questions" },
      },
    ];
    await withDiscussion(
      async (f) => {
        assert.equal(f.context.statuses.get("plan-mode"), "plan active");
        await f.command("exit");
        await f.command("start");
        assert.equal(f.state().interactionMode, "discussion");
      },
      { settingsPath, branch },
    );
    assert.equal(await readFile(settingsPath, "utf8"), original);
  });
});

test("turning remembering off ignores and preserves the stored mode", async () => {
  await withSettingsPath(async (settingsPath) => {
    const original = '{"rememberInteractionMode":false,"lastInteractionMode":"discussion"}\n';
    await writeFile(settingsPath, original);
    await withDiscussion(
      async (f) => {
        await f.command("start");
        assert.equal(f.state().interactionMode, "questions");
        await f.dispatch(DISCUSSION_KEY_INPUT);
        await f.dispatch(DISCUSSION_KEY_INPUT);
        assert.equal(f.state().interactionMode, "questions");
      },
      { settingsPath },
    );
    assert.equal(await readFile(settingsPath, "utf8"), original);
  });
});

test("failure to save the preference does not undo a successful mode switch", async () => {
  await withSettingsPath(async (settingsPath) => {
    await writeFile(settingsPath, '{"rememberInteractionMode":true}\n');
    await withDiscussion(
      async (f) => {
        await f.command("start");
        assert.equal(f.state().interactionMode, "questions");
        await writeFile(settingsPath, "{");
        const { awaitPlanModeSettingsWrites } = await import("../src/settings.js");
        await f.dispatch(DISCUSSION_KEY_INPUT);
        await awaitPlanModeSettingsWrites(settingsPath);
        assert.equal(f.state().interactionMode, "discussion");
        assert.match(f.context.notifications.at(-1)?.message ?? "", /Unable to remember Plan interaction mode/u);
        assert.equal(await readFile(settingsPath, "utf8"), "{");
      },
      { settingsPath },
    );
  });
});
