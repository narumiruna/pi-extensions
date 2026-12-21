import { createInterface } from "node:readline";
import { consumeLaunchEnvelope, FLEET_LAUNCH_ENV_KEYS } from "../src/children/envelope.js";
import { DEFAULT_MESSAGE_TTL_MS, FLEET_PROTOCOL_VERSION, parseInvite } from "../src/peers/protocol/index.js";
import { FleetTransport } from "../src/peers/transport.js";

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
    if (message.mode === "request") {
      const issuedAt = Date.now();
      await transport.send(message.fromSessionId, {
        id: `reply_${message.id}`,
        fromSessionId: message.toSessionId,
        toSessionId: message.fromSessionId,
        mode: "reply",
        replyTo: message.id,
        text: "Request complete",
        issuedAt,
        expiresAt: issuedAt + DEFAULT_MESSAGE_TTL_MS,
      });
    }
  },
});
await transport.start();
process.stdout.write(
  `${JSON.stringify({
    type: "ready",
    cwd: process.cwd(),
    launchId: envelope.launchId,
    model: envelope.model,
    profile: process.env.PI_CODING_AGENT_DIR,
    environmentConsumed: FLEET_LAUNCH_ENV_KEYS.every((key) => process.env[key] === undefined),
  })}\n`,
);
for await (const line of lines) {
  if (line === "idle") idle = true;
  if (line === "allow-requests") {
    transport.setAcceptsRequests(true);
    process.stdout.write('{"type":"requests-enabled"}\n');
  }
  if (line === "stop") break;
}
lines.close();
process.stdin.destroy();
await transport.stop();
