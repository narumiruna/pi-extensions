import type { RemoteCompactionProtocol } from "./model-api.js";
import { abortError, type RemoteCompactionRequest, type RemoteCompactionResponse } from "./remote-types.js";

export type {
  PriorCheckpointPayload,
  RemoteCompactionRequest,
  RemoteCompactionResponse,
} from "./remote-types.js";

async function loadTransport(protocol: RemoteCompactionProtocol) {
  switch (protocol) {
    case "responses-compact":
      return (await import("./remote-compact.js")).requestResponsesCompact;
    case "remote-v2":
      return (await import("./remote-v2.js")).requestRemoteCompactionV2;
    case "context-management":
      return (await import("./remote-context-management.js")).requestContextManagement;
    default:
      throw new Error("Unsupported remote compaction protocol");
  }
}

export async function requestRemoteCompaction(
  request: RemoteCompactionRequest,
  isCurrent?: () => boolean,
): Promise<RemoteCompactionResponse> {
  if (request.signal.aborted) throw abortError();
  const transport = await loadTransport(request.protocol);
  if (request.signal.aborted || (isCurrent && !isCurrent())) throw abortError();
  return transport(request);
}
