import { getAgentDir, withFileMutationQueue } from "@earendil-works/pi-coding-agent";
import { configureEngineHost } from "../src/engine/host.js";

// Use a disposable root in subprocess engine tests.
configureEngineHost({ root: getAgentDir, mutate: withFileMutationQueue, review: async () => false });
