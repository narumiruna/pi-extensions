import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { replaceControlCharacters, stripTerminalSequences } from "@earendil-works/pi-tui";
import type { Command } from "./index.js";
import type { Reply } from "./output.js";

const root = fileURLToPath(new URL("../../../../", import.meta.url));

export function launch(extensions: string[]) {
  if (process.platform !== "linux") throw new Error("pi_debug start requires Linux and Bubblewrap (bwrap).");
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  for (const name of extensions) {
    if (!manifest.pi.extensions.includes(`./packages/${name}/src/index.ts`)) {
      throw new Error(`Unknown workspace extension: ${name}. See pi.extensions in package.json.`);
    }
  }
  if (!existsSync(join(root, "packages/pi-tui-kit/dist/testing/index.js"))) {
    throw new Error("Build Pi TUI Kit first: npm run build --workspace @narumitw/pi-tui-kit");
  }

  const mounts = [
    "node_modules",
    "package.json",
    "packages/pi-tui-kit",
    ...extensions.map((name) => `packages/${name}`),
  ];
  const args = [
    ["--unshare-all", "--die-with-parent", "--new-session"],
    ["--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp"],
    ["--ro-bind", "/usr", "/usr"],
    ["--ro-bind", "/lib", "/lib"],
    ["--ro-bind-try", "/lib64", "/lib64"],
    ["--symlink", "usr/bin", "/bin"],
    ["--ro-bind", process.execPath, "/opt/node"],
    ...mounts.map((path) => ["--ro-bind", join(root, path), `/repo/${path}`]),
    ...["driver.ts", "inspect.ts", "mock.ts", "observe.ts"].map((file) => [
      "--ro-bind",
      fileURLToPath(new URL(file, import.meta.url)),
      `/repo/${file}`,
    ]),
    ["--dir", "/home/pi", "--dir", "/project", "--chdir", "/project"],
    ["/opt/node", "/repo/driver.ts"],
  ];
  const child = spawn("bwrap", args.flat(), {
    env: { HOME: "/home/pi", PATH: "/opt:/usr/bin:/bin", LANG: "C.UTF-8", PI_OFFLINE: "1" },
    stdio: ["ignore", "ignore", "pipe", "ipc"],
  });

  const exited = new AbortController();
  let diagnostic = "";
  child.stderr?.on("data", (chunk) => {
    diagnostic = (diagnostic + chunk).slice(-2048);
  });
  const closed = new Promise<void>((resolve) => {
    child.on("error", (error) => {
      exited.abort(error);
      if (!child.pid) resolve();
    });
    child.once("exit", (code, signal) => {
      const reason = replaceControlCharacters(stripTerminalSequences(diagnostic));
      exited.abort(new Error(`Pi debug driver exited (${code ?? signal}). ${reason}`));
      resolve();
    });
  });

  return {
    closed,
    async request(command: Command, cancel?: AbortSignal): Promise<Reply> {
      const signal = AbortSignal.any([exited.signal, AbortSignal.timeout(30_000), ...(cancel ? [cancel] : [])]);
      signal.throwIfAborted();
      const next = once(child, "message", { signal });
      child.send(command);
      try {
        const [reply] = await next;
        return reply;
      } catch (error) {
        if (child.exitCode === 0 && exited.signal.aborted) return { kind: "exited" };
        throw signal.reason ?? error;
      }
    },
    async close() {
      if (child.connected) child.disconnect();
      const timeout = setTimeout(() => child.kill("SIGKILL"), 1500);
      await closed;
      clearTimeout(timeout);
    },
  };
}
