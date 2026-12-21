export function mergeReviewReason(input: {
  planned: boolean;
  hasConflicts: boolean;
  partialSync: boolean;
  auto: boolean;
  selectionCompatible: boolean;
}) {
  if (!input.planned || (input.hasConflicts && (!input.partialSync || input.auto)))
    return input.selectionCompatible ? "both-changed" : "remote-or-policy-changed";
}

export function planMerge(input: {
  publicationChanged: boolean;
  localChanged: boolean;
  partialSync: boolean;
  remoteVersion: number;
}) {
  const publish = input.publicationChanged || (input.partialSync && input.remoteVersion < 3);
  if (!publish && !input.localChanged) return { kind: "accept" } as const;
  return { kind: "transfer", publish, apply: input.localChanged } as const;
}
