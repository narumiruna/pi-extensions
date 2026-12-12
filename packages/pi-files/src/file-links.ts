import { isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { TUI } from "@earendil-works/pi-tui";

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

export function createFileLinks(reference: TUI, cwd: string, open: (path: string) => void) {
  let renderer: TUI | undefined;
  let restore: (() => void) | undefined;
  let disposed = false;

  function sync() {
    if (disposed) return;
    const current = reference.valueOf() as TUI;
    if (current === renderer) return;
    restore?.();
    restore = undefined;
    renderer = current;
    if (current.mode !== "fullscreen") return;
    const descriptor = Object.getOwnPropertyDescriptor(current, "openUrl");
    if (!descriptor?.writable || typeof descriptor.value !== "function") return;
    const original = descriptor.value;
    const activate = (href: string) => {
      const path = disposed || renderer !== current || current.hasOverlay() ? undefined : projectLinkPath(cwd, href);
      if (path) open(path);
      else original.call(current, href);
    };
    if (!Reflect.set(current, "openUrl", activate)) return;
    restore = () => {
      if (Reflect.get(current, "openUrl") === activate) Reflect.set(current, "openUrl", original);
    };
  }

  sync();
  return {
    render() {
      sync();
      return [];
    },
    invalidate() {},
    dispose() {
      disposed = true;
      restore?.();
      restore = undefined;
    },
  };
}
