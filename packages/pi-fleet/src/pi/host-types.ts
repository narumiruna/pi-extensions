import type { FleetLaunchEnvelope } from "../children/envelope.js";
import type { FleetMessage } from "../peers/protocol/index.js";

export interface FleetHost {
  readonly owner: object;
  readonly pid: number;
  readonly sessionId: string;
  readonly name?: string;
  readonly cwd: string;
  readonly model?: FleetLaunchEnvelope["model"];
  readonly interactive: boolean;
  history(): { messageIds: string[]; consumedLaunchIds: Set<string> };
  isIdle(): boolean;
  hasPendingMessages(): boolean;
  deliver(message: FleetMessage, triggerTurn: boolean): void;
  shutdown(): void;
  status(text?: string): void;
  notify(message: string, level: "info" | "warning" | "error"): void;
  confirmLaunch(target: string, name: string, cwd: string, signal: AbortSignal): Promise<boolean>;
}
