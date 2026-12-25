import { projectRows, projectScalars, responseRecord } from "../_shared/responseProjection.ts";

const personalLimits = ["daily", "monthly", "requests", "rpm", "blocked"] as const;
const publicSettings = ["temperature", "top_p", "output", "context", "history", "timeout",
  "daily", "monthly", "requests", "rpm", "server_daily", "server_rpm", "concurrency",
  "provider", "endpoint", "model", "enabled", "json_mode", "memory", "start", "end", "revision", "has_key"] as const;
type PublicControlOp = "status" | "settings" | "capacity" | "users" | "report" | "save" | "limit";

// The runtime control RPC also supplies private provider credentials and
// reservation information internally; none of those fields belong in client DTOs.
export function publicControlError(input: unknown) {
  const row = responseRecord(input);
  const knownErrors = ["INVALID", "STALE", "RANGE", "FORMAT", "MODEL_UNAVAILABLE",
    "AI_NOT_CONFIGURED", "UPSTREAM", "QUOTA", "BUSY", "BLOCKED", "SCHEDULE", "CONTEXT",
    "SERVICE_UNAVAILABLE"];
  const status = row?.status;
  return {
    error: typeof row?.error === "string" && knownErrors.includes(row.error)
      ? row.error : "SERVICE_UNAVAILABLE",
    ...(typeof status === "number" && Number.isInteger(status) && status >= 100 && status <= 599
      ? { status } : {}),
  };
}

export function publicControlResult(op: PublicControlOp, input: unknown): unknown {
  const row = responseRecord(input);
  if (row?.error) return publicControlError(row);
  switch (op) {
    case "status":
      return projectScalars(row, ["enabled", "used", "daily"]);
    case "settings": {
      const days = row?.days;
      return {
        ...projectScalars(row, publicSettings),
        days: Array.isArray(days)
          ? days.filter((day: unknown) => typeof day === "number" &&
              Number.isInteger(day) && day >= 0 && day <= 6)
          : [],
      };
    }
    case "capacity":
      return projectScalars(row, ["tokens", "recent", "active", "failed"]);
    case "users":
      return Array.isArray(input) ? input.filter(item => responseRecord(item) !== null).map(item => {
        const person = responseRecord(item);
        const limits = responseRecord(person?.limits);
        return { ...projectScalars(person, ["user_id", "full_name"]),
          limits: limits ? projectScalars(limits, personalLimits) : null };
      }) : [];
    case "report":
      return projectRows(input, ["full_name", "user_id", "model", "requests", "input_tokens",
        "output_tokens", "estimated", "failed", "running", "latency"]);
    case "save":
    case "limit":
      // Save and limit callers refresh separately; return only their result metadata.
      return projectScalars(row, ["ok", "success", "revision"]);
  }
}
