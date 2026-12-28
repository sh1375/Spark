// Query parameters are untrusted routing metadata, never a source of authenticated
// identity. Reject duplicates after URL decoding, so even %xx aliases cannot
// cause one layer to select a different value than another.
function uniqueAllowed(url: string, allowed: readonly string[]): URLSearchParams | null {
  const keys = new Set(allowed);
  const seen = new Set<string>();
  const query = new URL(url).searchParams;
  for (const [key] of query) {
    if (!keys.has(key) || seen.has(key)) return null;
    seen.add(key);
  }
  return query;
}

const chatActions = ["effective", "download", "policy", "cancel"] as const;
const destinations = ["channel", "conversation"] as const;
const chatUpload = ["channel", "conversation", "request", "ext", "size", "locked"] as const;

export function chatAttachmentQuery(url: string): URLSearchParams | null {
  const query = uniqueAllowed(url, [...chatActions, ...chatUpload]);
  if (!query) return null;
  const actions = chatActions.filter(action => query.has(action));
  // Operation flags have exactly one canonical representation and are exclusive.
  if (actions.length > 1 || actions.some(action => query.get(action) !== "1")) return null;
  if (destinations.every(key => query.has(key))) return null;
  if (query.has("locked") && query.get("locked") !== "1") return null;
  const action = actions[0];
  const allowed = action === "effective" ? ["effective", ...destinations]
    : action ? [action] : chatUpload;
  return [...query.keys()].every(key => (allowed as readonly string[]).includes(key)) ? query : null;
}

export function taskAttachmentQuery(url: string): URLSearchParams | null {
  return uniqueAllowed(url, ["task", "size"]);
}

export function safirQuery(url: string): URLSearchParams | null {
  const query = uniqueAllowed(url, ["upload", "confirm", "revision", "size", "ext", "request_id"]);
  if (!query) return null;
  if (!query.has("upload")) return [...query.keys()].length === 0 ? query : null;
  // Upload is a different body format and cannot fall through to a JSON operation.
  return query.get("upload") === "1" ? query : null;
}

export function smsQuery(url: string): URLSearchParams | null {
  const query = uniqueAllowed(url, ["provider_test"]);
  if (!query) return null;
  return !query.has("provider_test") || query.get("provider_test") === "1" ? query : null;
}
