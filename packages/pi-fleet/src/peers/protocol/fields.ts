const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/u;
const ENDPOINT_ID = /^[a-f0-9]{24}$/u;

export function requiredId(value: unknown, label: string): string {
  if (typeof value !== "string" || !SAFE_ID.test(value)) {
    throw new Error(`Pi Fleet ${label} is invalid`);
  }
  return value;
}

export function requiredEndpointId(value: unknown, label: string): string {
  if (typeof value !== "string" || !ENDPOINT_ID.test(value)) {
    throw new Error(`Pi Fleet ${label} is invalid`);
  }
  return value;
}

export function optionalId(value: unknown, label: string): string | undefined {
  if (value === undefined) return undefined;
  return requiredId(value, label);
}

export function optionalBoundedString(value: unknown, label: string, maxBytes: number): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || Buffer.byteLength(value, "utf8") > maxBytes) {
    throw new Error(`Pi Fleet ${label} is invalid`);
  }
  return value;
}

export function optionalPositiveInteger(value: unknown, label: string, maximum: number): number | undefined {
  if (value === undefined) return undefined;
  const normalized = finiteInteger(value, label);
  if (normalized < 1 || normalized > maximum) throw new Error(`Pi Fleet ${label} is invalid`);
  return normalized;
}

export function finiteInteger(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new Error(`Pi Fleet ${label} is invalid`);
  }
  return value;
}

export function assertExactKeys(value: Record<string, unknown>, allowed: readonly string[], label: string): void {
  const allowedKeys = new Set(allowed);
  for (const key of Object.keys(value)) {
    if (!allowedKeys.has(key)) throw new Error(`Pi Fleet ${label} contains an unknown field`);
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
