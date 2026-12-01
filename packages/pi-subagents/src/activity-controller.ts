import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { type ActivityCardSnapshot, createActivityCard } from "./activity-card.js";
import type { SubagentRuntime } from "./runtime.js";

export const ACTIVITY_ENTRY_TYPE = "pi-subagents-activity";
export const ACTIVITY_REDRAW_WIDGET_KEY = "subagents.activity-redraw";

type ActivityAnchor = { version: 1; jobId: string };

type Card = {
  entryId?: string;
  onBranch: boolean;
  snapshot: ActivityCardSnapshot | undefined;
  globalExpanded?: boolean;
  expanded: boolean;
  expandedRows: Set<number>;
  listeners: Set<() => void>;
};

type Session = {
  ctx: ExtensionContext;
  cards: Map<string, Card>;
  unsubscribe(): void;
  redraw?: () => void;
  widgetInstalled: boolean;
};

export interface ActivityView {
  jobId: string;
  getSnapshot(): ActivityCardSnapshot | undefined;
  isRowExpanded(id: number): boolean;
  toggleRow(id: number): void;
  subscribe(listener: () => void): () => void;
}

export function createActivityController(pi: ExtensionAPI, runtime: SubagentRuntime) {
  let session: Session | undefined;

  function current(owner: Session, jobId: string, card: Card): boolean {
    return session === owner && owner.cards.get(jobId) === card;
  }

  function requestRedraw(owner: Session): void {
    if (session === owner) owner.redraw?.();
  }

  function toggleRow(owner: Session, jobId: string, card: Card, id: number): void {
    if (!current(owner, jobId, card) || !card.snapshot?.rows.some((row) => row.id === id)) return;
    if (!card.expandedRows.delete(id)) card.expandedRows.add(id);
    publish(owner, card);
  }

  function publish(owner: Session, card: Card): void {
    if (card.onBranch) requestRedraw(owner);
    for (const listener of card.listeners) {
      try {
        listener();
      } catch {}
    }
  }

  function sync(owner: Session, jobId: string): void {
    const card = owner.cards.get(jobId);
    if (!card || session !== owner) return;
    card.snapshot = runtime.getActivity(jobId);
    if (card.snapshot) {
      const visible = new Set(card.snapshot.rows.map((row) => row.id));
      for (const id of card.expandedRows) if (!visible.has(id)) card.expandedRows.delete(id);
    } else {
      owner.cards.delete(jobId);
      card.expandedRows.clear();
    }
    publish(owner, card);
    if (!card.snapshot) card.listeners.clear();
  }

  function mountRedraw(owner: Session): boolean {
    if (owner.redraw) return true;
    owner.widgetInstalled = true;
    owner.ctx.ui.setWidget(
      ACTIVITY_REDRAW_WIDGET_KEY,
      (tui) => {
        const redraw = () => tui.requestRender();
        if (session === owner) owner.redraw = redraw;
        return {
          render: () => [],
          invalidate() {},
          dispose() {
            if (owner.redraw === redraw) owner.redraw = undefined;
          },
        };
      },
      { placement: "belowEditor" },
    );
    return owner.redraw !== undefined;
  }

  pi.registerEntryRenderer<ActivityAnchor>(ACTIVITY_ENTRY_TYPE, (entry, options, theme) => {
    const owner = session;
    const data = entry.data;
    if (!owner || data?.version !== 1 || typeof data.jobId !== "string") return undefined;
    const { jobId } = data;
    const card = owner.cards.get(jobId);
    if (!card?.onBranch || !card.snapshot || (card.entryId !== undefined && card.entryId !== entry.id))
      return undefined;
    card.entryId = entry.id;
    if (card.globalExpanded !== options.expanded) {
      card.globalExpanded = options.expanded;
      card.expanded = options.expanded;
    }
    return createActivityCard({
      theme,
      getSnapshot: () => (current(owner, jobId, card) && card.onBranch ? card.snapshot : undefined),
      isExpanded: () => card.expanded,
      toggleCard: () => {
        if (!current(owner, jobId, card)) return;
        card.expanded = !card.expanded;
        requestRedraw(owner);
      },
      isRowExpanded: (id) => card.expandedRows.has(id),
      toggleRow: (id) => toggleRow(owner, jobId, card, id),
    });
  });

  function stop(): void {
    const owner = session;
    session = undefined;
    if (!owner) return;
    owner.unsubscribe();
    for (const [jobId, card] of owner.cards) {
      runtime.clearActivity(jobId);
      card.snapshot = undefined;
      card.listeners.clear();
      card.expandedRows.clear();
    }
    owner.cards.clear();
    owner.redraw = undefined;
    if (owner.widgetInstalled) owner.ctx.ui.setWidget(ACTIVITY_REDRAW_WIDGET_KEY, undefined);
  }

  return {
    start(ctx: ExtensionContext): void {
      stop();
      if (ctx.mode !== "tui" || !ctx.hasUI) return;
      const owner: Session = { ctx, cards: new Map(), widgetInstalled: false, unsubscribe: () => undefined };
      owner.unsubscribe = runtime.subscribeActivity((jobId) => sync(owner, jobId));
      session = owner;
    },
    stop,
    attach(jobId: string, ctx: ExtensionContext): void {
      const owner = session;
      if (!owner || ctx.mode !== "tui" || ctx.sessionManager !== owner.ctx.sessionManager) return;
      try {
        if (!mountRedraw(owner) || !runtime.trackActivity(jobId)) return;
        const card: Card = {
          onBranch: true,
          snapshot: runtime.getActivity(jobId),
          expanded: false,
          expandedRows: new Set(),
          listeners: new Set(),
        };
        owner.cards.set(jobId, card);
        pi.appendEntry<ActivityAnchor>(ACTIVITY_ENTRY_TYPE, { version: 1, jobId });
      } catch {
        owner.cards.delete(jobId);
        runtime.clearActivity(jobId);
      }
    },
    navigate(ctx: ExtensionContext): void {
      const owner = session;
      if (!owner || ctx.sessionManager !== owner.ctx.sessionManager || owner.cards.size === 0) return;
      const ids = new Set(
        ctx.sessionManager
          .getBranch()
          .filter((entry) => entry.type === "custom")
          .map((entry) => entry.id),
      );
      let changed = false;
      for (const card of owner.cards.values()) {
        const onBranch = card.entryId !== undefined && ids.has(card.entryId);
        if (card.onBranch !== onBranch) {
          card.onBranch = onBranch;
          changed = true;
        }
      }
      if (changed) requestRedraw(owner);
    },
    view(ctx: ExtensionContext, jobId: string): ActivityView | undefined {
      const owner = session;
      const card = owner?.cards.get(jobId);
      if (!owner || !card || ctx.mode !== "tui" || ctx.sessionManager !== owner.ctx.sessionManager) return undefined;
      const visible = () => current(owner, jobId, card) && card.onBranch && card.entryId !== undefined;
      if (!visible()) return undefined;
      return {
        jobId,
        getSnapshot: () => (visible() ? card.snapshot : undefined),
        isRowExpanded: (id) => visible() && card.expandedRows.has(id),
        toggleRow: (id) => {
          if (visible()) toggleRow(owner, jobId, card, id);
        },
        subscribe(listener) {
          if (visible()) card.listeners.add(listener);
          return () => card.listeners.delete(listener);
        },
      };
    },
  };
}
