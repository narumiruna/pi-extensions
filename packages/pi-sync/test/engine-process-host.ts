import { getAgentDir, withFileMutationQueue } from "@earendil-works/pi-coding-agent";
import { installEngineFixtureHost } from "./engine-host.js";

// Use a disposable root in subprocess engine tests.
installEngineFixtureHost({ root: getAgentDir, mutate: withFileMutationQueue, review: async () => false });
