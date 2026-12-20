import { createInterface } from "node:readline";
import { consumeLaunchEnvelope, FLEET_LAUNCH_ENV_KEYS } from "../src/launch-envelope.js";
import { FLEET_PROTOCOL_VERSION, parseInvite } from "../src/protocol.js";
import { FleetTransport } from "../src/transport.js";

const baseDirectory = process.env.PI_FLEET_TEST_BASE;
delete process.env.PI_FLEET_TEST_BASE;
if (!baseDirectory) throw new Error("test runtime base is required");
const envelope = consumeLaunchEnvelope(process.env);
if (!envelope) throw new Error("launch envelope is required");
const lines = createInterface({ input: process.stdin });
let idle = true;
const transport = new FleetTransport({
  group: parseInvite(envelope.invite),
  peer: {
    protocolVersion: FLEET_PROTOCOL_VERSION,
    sessionId: "child-process",
    name: envelope.childName,
    cwd: process.cwd(),
    pid: process.pid,
    launchId: envelope.launchId,
    acceptsRequests: envelope.acceptsRequests,
  },
  baseDirectory,
  kickoffCapability: envelope.kickoffCapability,
  isIdle: () => idle,
  parent: {
    sessionId: envelope.parentSessionId,
    shutdownKey: envelope.shutdownKey,
    onShutdown: () => {
      lines.close();
      return true;
    },
  },
  onMessage: async (message) => {
    if (message.mode === "kickoff" || message.mode === "request") idle = false;
    process.stdout.write(`${JSON.stringify({ type: "message", message })}\n`);
  },
});
await transport.start();
process.stdout.write(
  `${JSON.stringify({
    type: "ready",
    cwd: process.cwd(),
    launchId: envelope.launchId,
    environmentConsumed: FLEET_LAUNCH_ENV_KEYS.every((key) => process.env[key] === undefined),
  })}\n`,
);
for await (const line of lines) {
  if (line === "idle") idle = true;
  if (line === "stop") break;
}
lines.close();
process.stdin.destroy();
await transport.stop();
