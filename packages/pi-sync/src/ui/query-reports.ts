import type { PublicationCapability } from "../engine/backends/sync-backend.js";
import type { QueryReports, QueryScope } from "../engine/host.js";
import { formatDifference, formatSelection } from "../engine/sync/decision-text.js";
import { safeTerminalText } from "./terminal-text.js";

function contentLines(config: QueryScope) {
  return [
    config.scope === "agent-directory"
      ? "included content: eligible files in the Pi agent directory"
      : `included content: ${config.include.map(safeTerminalText).join(", ") || "none"}`,
    ...(config.exclude === undefined
      ? []
      : [`excluded paths: ${config.exclude.map(safeTerminalText).join(", ") || "none"}`]),
    ...(config.reinclude === undefined
      ? []
      : [`re-included paths: ${config.reinclude.map(safeTerminalText).join(", ") || "none"}`]),
    `sessions: ${config.sessions ? "included" : "excluded"}`,
  ];
}

function fileCount(count: number) {
  return `${count} ${count === 1 ? "file" : "files"}`;
}

function reportSection(title: string, lines: readonly string[]) {
  return lines.length > 0 ? ["", title, ...lines.map((line) => `  ${line}`)] : [];
}

function storageSection(connection: string, destination: string, details: readonly string[]) {
  return reportSection(`Storage · ${safeTerminalText(connection)}`, [
    `Location: ${safeTerminalText(destination)}`,
    ...details,
  ]);
}

function publicationCapabilityDescription(capability: PublicationCapability) {
  switch (capability) {
    case "lease-protected":
      return "lease-protected (exact expected-ref update)";
    case "atomic-conditional":
      return "atomic-conditional (verified atomic precondition)";
    case "conditional-required":
      return "Read-only until atomic conditional writes are verified";
    case "read-check-write-verify":
      return "read-check-write-verify (visible races rejected; simultaneous unseen races remain possible)";
  }
}

export const queryReports: QueryReports = {
  diff: (lines, comparison) => `${lines.join("\n")}\n\n${formatDifference(comparison)}`,
  comparison: (config, destination, selection, warnings) => [
    `sync setup: ${config.setupName}`,
    `storage connection: ${config.connectionName}`,
    `storage location: ${safeTerminalText(destination)}`,
    ...contentLines(config),
    ...formatSelection(selection).split("\n"),
    ...warnings,
  ],
  status({
    scope: config,
    destination,
    capability,
    localFiles,
    firstSync,
    localChanged,
    remoteChanged,
    head,
    selection,
    warnings,
    checks,
  }) {
    const files = fileCount(localFiles);
    const comparison = firstSync
      ? [`Local: ${files}`, `Remote: ${head ? "snapshot available" : "empty"}`]
      : [
          `Local: ${localChanged ? "changed" : "unchanged"} (${files})`,
          `Remote: ${remoteChanged ? "changed" : "unchanged"}`,
        ];
    return [
      `Remote status · ${safeTerminalText(config.setupName)}`,
      ...reportSection(firstSync ? "No previous sync recorded" : "Changes since last sync", [
        ...comparison,
        ...(head ? formatSelection(selection).split("\n") : []),
      ]),
      ...reportSection("Needs attention", warnings),
      ...storageSection(config.connectionName, destination, [
        `Publication safety: ${publicationCapabilityDescription(capability)}`,
        ...(head
          ? [
              `Latest snapshot: ${safeTerminalText(head.snapshotId)}`,
              `Device: ${safeTerminalText(head.machine)}`,
              `Created: ${safeTerminalText(head.createdAt)}`,
            ]
          : firstSync
            ? []
            : ["Latest snapshot: none"]),
      ]),
      ...reportSection("Background activity", checks),
      ...reportSection("Sync scope", contentLines(config)),
    ].join("\n");
  },
  doctor({ scope: config, storage: backend, attention, localChecks, storageChecks }) {
    return [
      config ? `Diagnostics · ${safeTerminalText(config.setupName)}` : "Diagnostics",
      ...reportSection("Needs attention", attention),
      ...reportSection("Local checks", localChecks),
      ...(config && backend
        ? storageSection(config.connectionName, backend.destination, [
            ...storageChecks,
            `Publication safety: ${publicationCapabilityDescription(backend.capability)}`,
          ])
        : []),
      ...(config ? reportSection("Sync scope", contentLines(config)) : []),
    ].join("\n");
  },
};
