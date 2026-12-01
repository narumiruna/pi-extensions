export const upgradeBlockers = {
  busy: "Daemon update deferred while sync work is active. Let it finish, then use /reload or retry the daemon CLI.",
  repair:
    "Daemon update blocked by uncertain consent or queue cleanup. Follow the daemon recovery guide before retrying.",
  unattended: "Review or revoke unattended Pi Sync permission before stopping or replacing the daemon.",
  legacy:
    "This older daemon does not support guarded upgrades. Let sync work finish, run restart from the intended daemon CLI, then /reload.",
};

export class DaemonUpgradeBlockedError extends Error {
  constructor(
    readonly instance: string,
    reason: keyof typeof upgradeBlockers,
  ) {
    super(upgradeBlockers[reason]);
    this.name = "DaemonUpgradeBlockedError";
  }
}
