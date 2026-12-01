import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { onTestFinished, test, vi } from "vitest";
import { main } from "../src/cli.js";
import { DaemonError as TransportError } from "../src/client-transport.js";
import { DaemonUpgradeBlockedError as StartupError } from "../src/daemon-startup.js";
import { readUpgradeOwner, runtimePaths } from "../src/identity.js";
import {
  DaemonError,
  DaemonUpgradeBlockedError,
  findDaemon,
  inspectDaemonRecovery,
  inspectDaemonStatus,
  requestDaemon,
  stopDaemonForRecovery,
} from "../src/index.js";
import { withRpcServer } from "./rpc-server-fixture.js";

test("CLI and public client inspect and stop only the existing isolated owner", async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "pi-sync-startup-routes-")));
  onTestFinished(() => fs.rm(root, { recursive: true, force: true }));
  const paths = await runtimePaths(root);
  onTestFinished(() => fs.rm(paths.directory, { recursive: true, force: true }));
  const output = vi.spyOn(console, "log").mockImplementation(() => {});
  const jsonOutput = () => JSON.parse(String(output.mock.lastCall?.[0]));
  assert.equal(DaemonError, TransportError);
  assert.equal(DaemonUpgradeBlockedError, StartupError);

  await main(["--help"]);
  assert.match(String(output.mock.lastCall?.[0]), /status\/stop\/repair-upgrade never start a service/u);
  await main(["stop", "--root", root]);
  assert.deepEqual(jsonOutput(), { running: false, root });
  await main(["status", "--root", root]);
  assert.equal(jsonOutput().running, false);
  assert.equal(await inspectDaemonRecovery(root), undefined);
  await assert.rejects(fs.lstat(paths.directory), { code: "ENOENT" });

  const stoppedOwner = await withRpcServer(
    root,
    async () => undefined,
    async ({ server }) => {
      const target = { root, pid: server.identity.pid, instance: server.identity.instance };
      assert.equal((await findDaemon(root))?.identity.instance, target.instance);
      assert.deepEqual(await inspectDaemonRecovery(root), target);
      await assert.rejects(requestDaemon(paths, server.identity, "nonexistent", {}), DaemonError);
      const status = await inspectDaemonStatus(root);
      assert.equal(status.running, true);
      await main(["status", "--root", root]);
      assert.deepEqual(jsonOutput(), status);
      await main(["stop", "--root", root]);
      assert.deepEqual(jsonOutput(), { stopped: true, root });
      assert.equal(await inspectDaemonRecovery(root), undefined);
      return target;
    },
  );
  await assert.rejects(stopDaemonForRecovery(stoppedOwner), /owner changed/u);
  assert.equal(await readUpgradeOwner(paths), undefined);
});
