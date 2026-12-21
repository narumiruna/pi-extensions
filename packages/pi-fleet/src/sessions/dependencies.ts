import type { FleetTransportOptions, FleetTransportPort } from "../peers/connection-types.js";

export interface SessionDependencies {
  createTransport(options: FleetTransportOptions): FleetTransportPort;
  realpath(value: string): Promise<string>;
  isDirectory(value: string): Promise<boolean>;
  now(): number;
  randomId(prefix: string): string;
  sleep(milliseconds: number, signal?: AbortSignal): Promise<void>;
  environment: NodeJS.ProcessEnv;
  runtimeBaseDirectory?: string;
}
