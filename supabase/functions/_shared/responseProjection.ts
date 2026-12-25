// Build response DTOs from explicit public field names. In particular, never
// copy nested values from a privileged RPC into an otherwise scalar field.
type JsonScalar = string | number | boolean | null;

export function responseRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

export function projectScalars(value: unknown, fields: readonly string[]): Record<string, JsonScalar> {
  const record = responseRecord(value);
  const projected: Record<string, JsonScalar> = {};
  if (!record) return projected;
  for (const field of fields) {
    if (!Object.hasOwn(record, field)) continue;
    const item = record[field];
    if (item === null || typeof item === "string" || typeof item === "boolean" ||
        (typeof item === "number" && Number.isFinite(item))) {
      projected[field] = item;
    }
  }
  return projected;
}

export function projectRows(value: unknown, fields: readonly string[]): Record<string, JsonScalar>[] {
  return Array.isArray(value)
    ? value.filter(row => responseRecord(row) !== null).map(row => projectScalars(row, fields))
    : [];
}
