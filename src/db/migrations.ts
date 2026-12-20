export function assertMigrationHistory(applied: ReadonlySet<number>, expectedCount: number): void {
  let highest = 0;
  for (const version of applied) {
    if (!Number.isInteger(version) || version < 1 || version > expectedCount) {
      throw new Error(
        `Database schema version ${String(version)} is not supported by this build (expected migrations 1-${expectedCount}).`,
      );
    }
    if (version > highest) highest = version;
  }
  for (let version = 1; version <= highest; version += 1) {
    if (!applied.has(version)) {
      throw new Error(
        `Database schema migration history has a gap at version ${version}; refusing to run with an inconsistent schema.`,
      );
    }
  }
}
