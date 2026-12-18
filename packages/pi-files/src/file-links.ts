import { isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

export function projectLinkPath(cwd: string, href: string): string | undefined {
  const [destination] = href.split("#", 1);
  if (!destination || destination.includes("?") || /[\\\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(destination)) return;
  let path: string;
  try {
    if (/^file:\/\//i.test(destination)) {
      const url = new URL(destination);
      if (url.hostname) return;
      path = fileURLToPath(url);
    } else {
      path = decodeURIComponent(destination);
      if (/^[a-z][a-z\d+.-]*:/i.test(path) && !isAbsolute(path)) return;
      if (path.includes("\\")) return;
    }
  } catch {
    return;
  }
  if (/^[\\/]{2}|[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(path)) return;
  const local = relative(cwd, resolve(cwd, path));
  if (!local || local === ".." || local.startsWith(`..${sep}`) || isAbsolute(local)) return;
  return local;
}

interface ViewerRequest {
  session: object;
  href: string;
  offer(open: () => void): void;
}

function viewerRequest(data: unknown): ViewerRequest | undefined {
  try {
    if (!data || typeof data !== "object" || Array.isArray(data)) return;
    const { session, href, offer } = data as Partial<ViewerRequest>;
    if (!session || typeof session !== "object" || typeof href !== "string" || typeof offer !== "function") return;
    return { session, href, offer };
  } catch {
    return;
  }
}

export function registerViewerOffers(
  pi: ExtensionAPI,
  busy: (session: object) => boolean,
  openFile: (ctx: ExtensionContext, path: string) => Promise<void>,
) {
  let current: { session: object; ctx: ExtensionContext; cwd: string } | undefined;
  function activate(ctx: ExtensionContext) {
    const session = ctx.sessionManager;
    if (ctx.mode === "tui" && ctx.hasUI) current = { session, ctx, cwd: ctx.cwd };
    else if (current?.session === session) current = undefined;
  }
  pi.on("session_start", (_event, ctx) => activate(ctx));
  pi.on("session_tree", (_event, ctx) => {
    if (current?.session === ctx.sessionManager) activate(ctx);
  });
  pi.on("session_shutdown", (_event, ctx) => {
    if (current?.session === ctx.sessionManager) current = undefined;
  });

  pi.events.on("files:viewer-offer:v1", (data) => {
    const request = viewerRequest(data);
    const owner = current;
    if (!request || !owner || request.session !== owner.session) return;
    const { session, ctx, cwd } = owner;
    const available = () => {
      if (current !== owner || busy(session)) return false;
      try {
        return (
          ctx.sessionManager === session && ctx.cwd === cwd && ctx.mode === "tui" && ctx.hasUI && !ctx.signal?.aborted
        );
      } catch {
        return false;
      }
    };
    if (!available()) return;
    const path = projectLinkPath(cwd, request.href);
    if (!path) return;
    const signal = ctx.signal;
    let used = false;
    request.offer(() => {
      if (used) return;
      used = true;
      if (signal?.aborted || !available()) return;
      void openFile(ctx, path).catch(() => {});
    });
  });
}
