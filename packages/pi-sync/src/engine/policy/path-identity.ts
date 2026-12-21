export function mergePathIdentity(filePath: string) {
  return Buffer.from(filePath, "utf8").toString("utf8").normalize("NFC").toLowerCase();
}

export function collidingPaths(paths: readonly string[]) {
  const byLower = new Map<string, string[]>();
  for (const filePath of paths) {
    const lower = mergePathIdentity(filePath);
    const variants = byLower.get(lower) ?? [];
    variants.push(filePath);
    byLower.set(lower, variants);
  }
  const result = new Set<string>();
  for (const variants of byLower.values()) {
    if (variants.length > 1) for (const variant of variants) result.add(variant);
  }
  for (const filePath of paths) {
    const segments = mergePathIdentity(filePath).split("/");
    for (let length = 1; length < segments.length; length += 1) {
      const ancestors = byLower.get(segments.slice(0, length).join("/"));
      if (ancestors) {
        result.add(filePath);
        for (const ancestor of ancestors) result.add(ancestor);
      }
    }
  }
  return result;
}
