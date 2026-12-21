export function requiresPushBaseline(input: {
  auto: boolean;
  explicitPush: boolean;
  agentDirectory: boolean;
  previousScope: boolean;
}) {
  return input.auto && (input.explicitPush || input.agentDirectory || input.previousScope);
}

export function planPush(input: {
  directional: boolean;
  explicitPush: boolean;
  force: boolean;
  remoteChanged: boolean;
  hasHead: boolean;
}) {
  if (input.directional || input.force || (!input.explicitPush && !input.remoteChanged))
    return { kind: "continue" } as const;
  return { kind: "compare", reason: input.hasHead ? "remote-or-policy-changed" : "remote-empty" } as const;
}
