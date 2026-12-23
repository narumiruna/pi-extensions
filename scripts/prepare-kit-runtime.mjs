import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { prepareWorkspaceRuntime } from "./prepare-workspace-runtime.mjs";

export function prepareKitRuntime(
  packageRoot = fileURLToPath(new URL("../packages/pi-tui-kit", import.meta.url)),
  options = {},
) {
  return prepareWorkspaceRuntime(packageRoot, {
    ...options,
    async finalize(root, staging, sources) {
      if (sources.includes("terminal-text.ts")) await bundleTerminalText(root, staging);
    },
  });
}

export async function bundleTerminalText(packageRoot, outdir) {
  const { metafile } = await build({
    absWorkingDir: packageRoot,
    entryPoints: ["src/terminal-text.ts"],
    outdir,
    bundle: true,
    packages: "external",
    platform: "node",
    format: "esm",
    target: "es2024",
    sourcemap: true,
    metafile: true,
  });
  if (Object.values(metafile.outputs).some((output) => output.imports.length > 0)) {
    throw new Error("Kit terminal-text must not load runtime dependencies");
  }
}
