# Upgrade from a daemon-based Pi Sync release

Pi Sync now runs the sync engine in the Pi process. It does not bundle, start, connect to, stop, or replace a daemon. `/sync daemon`, including old subcommands, only shows retirement guidance. There is no daemon fallback. Loading this release does not convert existing setups or change snapshot, backup, journal, or state directory formats.

## Stop and verify the old owner before upgrading

Do this for each agent directory that used a daemon. Keep the old installation available until you verify exit. Use the exact agent directory from that installation, normally `~/.pi/agent`.

1. In the old release, turn off automatic work for the setups that use it, including shutdown pushes. If you previously granted after-exit permission, revoke it for each affected setup using a compatible old release. Set the setup switch policy to **Switch only** before changing the active setup for revocation. Finish active work and resolve pending recovery in that release first. Keep private copies of settings, journals, and backups. Do not remove private owner or lock records to make cutover proceed.
2. Use the [legacy CLI for the installed build](./daemon-migration.md#daemon-cli) to run `status --root <agent-directory>`. Record the verified owner PID and check for a pending upgrade PID. An unavailable handshake, an ambiguous PID, or a missing lock does not prove exit. If you cannot verify ownership, stop here and keep the records.
3. Close all old Pi processes that use this agent directory, then run legacy `status` again. Do not run old and new Pi Sync versions as writers on the same directory. An idle process can own or start work even if there is no sync operation lock.
4. If the verified owner is still running, use `stop --root <agent-directory>` with the same compatible legacy CLI. Verify that the recorded owner has exited in the operating system, for example with `ps -p <pid> -o pid,args` on macOS or Linux, or Task Manager's **Details** tab on Windows. Check status again and resolve any pending or ambiguous ownership before proceeding. A successful `stop` alone does not prove process exit. Do not run `start`, `restart`, or another old Pi on that directory after this check.
5. Install or load the new Pi Sync release. Use `/sync` to verify the setup locally. Review the first transfer and re-enable only the automatic work you still want. Starting Pi with an existing opt-in can trigger eligible work, so leave automatic work off until you are ready.

## A remaining owner lock on Windows

A Windows restart can leave `owner.lock` and `identity.json` on disk. Even if the identity matches the agent directory and Windows reports that the recorded PID is absent, Pi Sync can still block writes. Check these records without changing them:

- `owner.lock` must be an empty directory created before `identity.json`. Both records need valid file IDs on the same local volume. The identity file must have only one link.
- The lock's last modification and metadata change must both be more than 30 seconds after the identity file's last metadata change and more than 30 seconds before the estimated Windows boot time. Pi Sync estimates boot time from system uptime.

A startup lock, pending recovery, or retained grant still blocks writes. `/sync diff` does not repair ownership. If the warning remains, keep both records and [verify the old owner](#stop-and-verify-the-old-owner-before-upgrading). Do not change timestamps or empty the lock directory.

## Compatibility after cutover

Before adding a setup or changing **On startup** or **On shutdown**, review [version 10 compatibility](../skills/configure-pi-sync/references/configuration.md#legacy-setups-and-upgrades). An older client or daemon cannot read the upgraded private settings file, even for a setup that still uses legacy options. Turning both actions Off does not downgrade the file.

The [legacy daemon guide](./daemon-migration.md) documents old CLI names and diagnostic output. Its daemon startup, handover, restart, and grant instructions do not apply to this release. The new Pi Sync blocks writes when it finds a live or uncertain legacy owner, pending legacy evidence, or a retained unattended grant. Resolve these blocks with compatible legacy tools before cutover. Keep the evidence if you cannot verify a safe exit. Do not restore a stale settings backup over newer bytes, clear a journal, or force a transfer to get past the block.
