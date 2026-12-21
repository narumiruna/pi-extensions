export function planInitialComparison(input: {
  settingsCompatible: boolean;
  hashesMatch: boolean;
  sessionsCompatible: boolean;
}) {
  if (!input.settingsCompatible) return { kind: "review", reason: "first-sync-settings-diverged" } as const;
  if (input.hashesMatch) return { kind: "accept" } as const;
  if (!input.sessionsCompatible) return { kind: "review", reason: "first-sync-sessions-diverged" } as const;
  return { kind: "pull" } as const;
}

export function planInitialSync<Remote>(input: {
  localChanged: boolean;
  remoteChanged: boolean;
  remote: Remote | undefined;
  matchingSnapshots: boolean;
}) {
  if (!input.remote) return { kind: "push" } as const;
  if (input.remoteChanged) {
    if (input.localChanged && input.matchingSnapshots) return { kind: "accept", remote: input.remote } as const;
    return { kind: "pull" } as const;
  }
  if (input.localChanged) return { kind: "push" } as const;
  return { kind: "check-baseline", remote: input.remote } as const;
}
