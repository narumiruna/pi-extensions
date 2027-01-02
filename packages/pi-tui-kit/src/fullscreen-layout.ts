import type { Component, ViewportTUI } from "@earendil-works/pi-tui";

export interface FullscreenLayoutOptions {
  original: Component;
  layout: Component;
  readRoot(): unknown;
}

export interface MountedFullscreenLayout {
  isCurrent(): boolean;
  restore(): Component | undefined;
}

interface Layer {
  renderer: readonly Component[];
  original: Component;
  covered?: Layer;
  active: boolean;
}

const layersKey = Symbol.for("@narumitw/pi-tui-kit/fullscreen-layout/v1");
const shared = globalThis as typeof globalThis & { [layersKey]?: WeakMap<Component, Layer> };

export function mountFullscreenLayout(
  tui: ViewportTUI,
  { original, layout, readRoot }: FullscreenLayoutOptions,
): MountedFullscreenLayout | undefined {
  const renderer = tui.children;
  const showing = (root: Component) => tui.mode === "fullscreen" && tui.children === renderer && readRoot() === root;
  if (layout === original || !showing(original)) return undefined;
  shared[layersKey] ??= new WeakMap<Component, Layer>();
  const layers = shared[layersKey];
  if (layers.has(layout)) return undefined;
  const previous = layers.get(original);
  const layer: Layer = {
    renderer,
    original,
    covered: previous?.renderer === renderer ? previous : undefined,
    active: true,
  };
  layers.set(layout, layer);

  const isCurrent = () => layer.active && showing(layout);
  const restore = (): Component | undefined => {
    if (!layer.active) return undefined;
    layer.active = false;
    layers.delete(layout);
    if (!showing(layout)) return undefined;
    let base = layer;
    while (base.covered && !base.covered.active) base = base.covered;
    tui.setLayoutRoot(base.original);
    return showing(base.original) ? base.original : undefined;
  };

  try {
    tui.setLayoutRoot(layout);
    if (isCurrent()) return { isCurrent, restore };
  } catch (error) {
    try {
      restore();
    } catch (rollbackError) {
      throw new AggregateError([error, rollbackError], "Fullscreen layout mount and rollback failed");
    }
    throw error;
  }
  restore();
  return undefined;
}
