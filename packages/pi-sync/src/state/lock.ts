export type * from "../engine/state/lock.js";
export {
  inspectLock,
  isLockGuardHeld,
  isStaleLock,
  lockFileExists,
  readLock,
  unlock,
  withLock,
} from "../engine/state/lock.js";
export { describeLock } from "../engine/state/lock-policy.js";
