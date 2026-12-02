export type DiffReviewStatus = "local-only" | "remote-only" | "different";

interface DiffReviewFile {
  id: string;
  path: string;
  status: DiffReviewStatus;
}

export type DiffReviewInventory =
  | { kind: "review"; lines: readonly string[]; files: readonly DiffReviewFile[] }
  | { kind: "unavailable"; message: string };

export type DiffReviewPreview =
  | { kind: "diff"; content: string }
  | { kind: "notice"; message: string }
  | { kind: "stale" };
