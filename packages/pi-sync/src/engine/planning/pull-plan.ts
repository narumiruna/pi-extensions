export function planPullSource<Remote>(input: {
  auto: boolean;
  selectionMatches: boolean;
  remote: Remote | undefined;
}) {
  if (input.auto && !input.selectionMatches) return { kind: "blocked", reason: "remote-selection" } as const;
  if (!input.remote) return { kind: "review", reason: "remote-empty" } as const;
  return { kind: "inspect", remote: input.remote } as const;
}

export function planPull(input: {
  auto: boolean;
  directional: boolean;
  force: boolean;
  hasBaseline: boolean;
  localChanged: boolean;
  remoteChanged: boolean;
}) {
  if (input.auto && !input.remoteChanged) return { kind: "unchanged" } as const;
  if (!input.directional && input.localChanged && input.remoteChanged && input.hasBaseline && !input.force)
    return { kind: "review", reason: "both-changed" } as const;
  return { kind: "continue" } as const;
}
