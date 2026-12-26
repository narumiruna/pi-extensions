# Child Account Binding v1

Pi Subagents uses two process-local `pi.events` channels, one in each process. Each responder calls `offer` **synchronously** during `emit` with a promise that settles later. Neither channel carries account credentials or accepts a path to executable code. These channels are for trusted extensions, not a security boundary.

Both packages must support this protocol. It is under development and is not available in `pi-accounts` 0.54.16 or `pi-subagents` 4.3.5. The [named account protocols](accounts-v1.md) are unchanged: `defaultAccount` is not the live selection, and `PI_ACCOUNT` still prevents explicit activation.

## Parent: `accounts:child-binding:v1`

After attachment checks, request the exact **child provider** using the parent's current `ctx.sessionManager` object and its `getSessionId()` value.

```ts
type Binding = { version: 1; name: string; bindingId: string };
type Reply =
  | { status: "unmanaged" }
  | { status: "builtin"; current(): boolean }
  | { status: "bound"; binding: Binding; current(): boolean; refresh(): Promise<boolean> }
  | { status: "blocked" };

type ParentRequest = {
  session: object;
  sessionId: string;
  provider: string;
  signal: AbortSignal;
  offer(pending: Promise<Reply>): void;
};
```

- `unmanaged`: Pi Accounts does not manage this provider. Apply normal provider and credential checks.
- `builtin`: the session uses Pi authentication. Apply the same checks; this is not proof of a valid remote login.
- `bound`: the session owner verified the named credential, effective authentication and provider configuration. It matched that credential against the stored record under lock, assigning an ID if the legacy record had none. If another process refreshed OAuth under the same verified ID, the owner synchronizes that provider against the pinned ID and retries the snapshot once. Concurrent admissions for the same session and provider wait in order, so they do not replace each other’s refresh. Each request can cancel its own wait.
- `blocked`: do not admit the job. A saved name or selection notification cannot establish ownership.

Without an offer **and** without a loaded `/accounts` command, Pi Subagents uses its ordinary standalone behavior. Otherwise it requires one offer and waits up to 30 seconds. Reject missing, duplicate, malformed, cancelled, stale or failed results. For `builtin` and `bound`, require `current() === true` immediately before admission. This checks the owner and selection, not the future validity of the credential.

## Child: `accounts:child-activate:v1`

For `bound` only, the parent freezes the binding at admission and passes it as `selection.account` in the private bootstrap beside the exact provider and model. The binding contains only the three fields above: version 1, the exact name (1–64 ASCII letters, digits, dots, underscores or hyphens), and a lowercase UUIDv4. The child receives no `PI_ACCOUNT` override. Its readiness probe uses the **child's** session manager:

```ts
type ChildRequest = {
  session: object;
  provider: string;
  model: string;
  binding: Binding;
  signal: AbortSignal;
  offer(pending: Promise<boolean>): void;
  confirm?(): void;
  refresh?(signal: AbortSignal): Promise<boolean>;
};
```

The parent resolves `child-auth.ts` only beside the loaded `/accounts` entry (`src/index.ts` or `dist/index.ts`) after checking the package manifest, canonical paths and project trust. This companion reads the same local store and verifies only that binding. It does not load the account menu, apply startup defaults, persist a selection or publish OAuth credential offers. For providers such as Radius, the companion authenticates and refreshes the account-specific catalog before requiring the exact model. The child's provisional startup model need not appear in this catalog. The probe requires exactly one offer resolving to `true` both before and after exact model selection. The companion calls `confirm()` after checking ownership to let the probe capture any refreshed provider registration. The probe rechecks the exact model, provider registration and availability before sending the task. Otherwise the child receives no task.

For every selected chat request, including retries, the companion checks ownership, the model and the actual key and headers at Pi's public provider `streamSimple` boundary. It revalidates the stored binding and sends only the freshly verified authentication. A missing or changed ID, a conflicting provider or unverifiable authentication stops dispatch. The child never assigns a missing ID or falls back to another login.

## OAuth renewal

When the credential needs renewal, the child calls its `refresh(signal)` callback without holding the file lock. The job broker authenticates the request and calls the **parent's** `refresh()` for that job. The child cannot select another account or provider. The reply is a boolean, not a credential. If the callback is missing or renewal fails, the child cannot renew locally.

The parent checks the pinned ID and expiry under the store lock. It renews only when necessary, even if the parent now uses another account. It saves the result under the same ID without activating the account in the parent. The child rereads the store and checks the binding and effective authentication before dispatch.

Cancellation and job timeouts stop the child's wait, not a renewal accepted by the parent. The parent gives the provider 60 seconds to return the new credential. This timer starts after the parent acquires the store lock. The child does not count time in the store queue, lock acquisition or persistence against this provider deadline. On graceful shutdown, Pi Subagents closes child connections and waits for accepted renewals to finish, including the store write. A forced exit, parent crash, lost provider response or storage failure can still require a new login. A new login requires new jobs.

## Limits and recovery

A `bindingId` is a local UUID, not a provider identity or proof of billing. This assumes fresh, non-reused IDs, trusted writers sharing one store, and OAuth refresh that preserves identity. Refresh keeps the ID; manual replacement and same-name recreation get new IDs. Revocation takes effect between calls, not during an in-flight request. The guard does not cover arbitrary endpoints, extensions, MCP servers or codemode model calls.

If you suspect a wrong account or a restored ID, stop spawning jobs and cancel affected work. Keep the newest valid credentials. Save the affected account again through `/accounts` to issue a fresh ID, signing in again if needed. Verify the selection before starting a new job. Never mix old and new writers; stop all processes sharing the file before a downgrade. See [Storage and migration](../../README.md#-storage-and-migration).
