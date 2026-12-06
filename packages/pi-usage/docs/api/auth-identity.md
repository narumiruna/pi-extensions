# Network-free usage identity checks

The audit covers the installed Pi implementation used by this repository. Recheck it when Pi changes its public auth API. A new safe cache-hit path needs both authoritative implementation evidence and tests for every applicable precedence and override branch; an unchanged credential snapshot is not sufficient.

| Effective-auth branch | Why local metadata cannot authorize a cache hit |
| --- | --- |
| Current model | Effective model auth composes provider auth and configured model headers; the visible model object does not contain every input |
| Explicit configured provider | Provider auth can differ from model-specific overrides and from another provider's auth |
| Custom model, provider, or resolved origin | A locally visible mismatch can reject a report, but matching visible origins do not prove the resolved origin or credential |
| Runtime key | Runtime credentials can override storage; public auth status reports presence, not effective key identity; empty overrides can fall through |
| Stored literal key | The runtime can use a different credential store, an override, or additional configured headers |
| Stored environment template | Raw stored data is not the resolved value and does not prove the complete effective source |
| Stored credential command | Resolution can execute a command that performs network work; a cached command result is not proof of current composed auth |
| Configured key or header | Literals, environment templates, and commands can participate; configured commands can run at request time |
| Ambient environment | An environment value cannot exclude higher-precedence runtime, storage, or configured auth |
| OAuth outside its refresh window | A still-valid stored token cannot exclude runtime/model overrides or another effective credential store |
| OAuth inside or at its refresh threshold | Resolution can acquire a lock, refresh remotely, and persist credentials; the installed threshold is five minutes before expiry |
| OAuth removed or rotated during resolution | Pi rereads the credential under its lock; an earlier token snapshot cannot authorize publication |
| Extension-owned auth | Public runtime resolvers can delegate to custom code without a network-free guarantee |
| Credential-source/readiness events | Participants can own asynchronous activation or other work; these protocols do not promise a network-free identity read |
| Fireworks target | Resolving even a saved target lists remote accounts; an unresolved target cannot be inferred from an old list |
| Native OpenAI companion | Both native and companion runtime identities, account IDs, origins, matching grants, and opt-in policy must remain valid |

Auth status, model lists, visible provider registrations, raw `readStoredCredential()` results, and usage-owned settings can reject some stale state, but none proves the full identity. Do not compose a partial auth resolver from these observations. In particular, invoking a composed provider's OAuth `toAuth()` is not a workaround: configured headers can still execute commands.

The inspected implementation paths are Pi's `model-registry`, `model-runtime`, and `provider-composer` modules and Pi AI's auth resolver.
