export interface RetiredSyncPreferences {
  agentMode?: boolean;
  continuous?: boolean;
}

export const disabledSyncPreferences = Object.freeze({ agentMode: false, continuous: false });

export function validateRetiredSyncPreferences(sync: Record<string, unknown>) {
  for (const key of ["agentMode", "continuous"])
    if (sync[key] !== undefined && typeof sync[key] !== "boolean") throw new Error(`${key} must be boolean.`);
}
