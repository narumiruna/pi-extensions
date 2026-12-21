export function hasRetiredRetry(options: object) {
  return "agentRetryRefusal" in options && Boolean(options.agentRetryRefusal);
}

export function hasRetiredResolution(options: object) {
  return ("agentAcceptance" in options && Boolean(options.agentAcceptance)) || hasRetiredRetry(options);
}

export function rejectRetiredRetry(options: object, operation: "sync" | "merge") {
  if (!hasRetiredRetry(options)) return;
  throw new Error(
    operation === "merge"
      ? "Refused-candidate retry requires foreground Autonomous sync in TUI or RPC."
      : "Enable Autonomous sync and use the foreground manager to retry a cached refusal.",
  );
}
