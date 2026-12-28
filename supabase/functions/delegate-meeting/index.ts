import { reportEdgeFailure } from "../_shared/edgeFailure.ts";
import { withCors } from "../_shared/cors.ts";
import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { requireFullAuthAccess, deniedResponse } from "../_shared/requireFullAuthAccess.ts";
import { boundedBusinessJson } from "../_shared/boundedBusinessJson.ts";
import { isUuid } from "../_shared/securityPrimitives.ts";

const corsHeaders = {
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

serve(withCors(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return json({ error: "Method not allowed" }, 405);
  }

  // ── FULL auth access gate ──────────────────────────────────────────────────────
  const authResult = await requireFullAuthAccess(req);
  if (!authResult.ok) return deniedResponse();
  const user = { id: authResult.userId! };

  const parsed = await boundedBusinessJson(req);
  if (!parsed.ok) return json({ error: parsed.error }, parsed.status);
  const payload = parsed.value;
  const allowedFields = new Set(["meeting_id", "inbox_entry_id", "delegate_to_id"]);
  if (Object.keys(payload).some((key) => !allowedFields.has(key))) {
    return json({ error: "Unexpected delegation field" }, 400);
  }
  const { meeting_id, inbox_entry_id, delegate_to_id } = payload;
  if (!isUuid(inbox_entry_id) || !isUuid(delegate_to_id) ||
      (meeting_id !== undefined && !isUuid(meeting_id))) {
    return json({ error: "Invalid delegation identifier" }, 400);
  }

  if (delegate_to_id.toLowerCase() === user.id.toLowerCase()) {
    return json({ error: "Cannot delegate to yourself" }, 400);
  }

  // Use the user client from the auth gate (user JWT + anon key)
  const userClient = authResult.userClient!;

  // Fetch the inbox entry to get updated_at for optimistic concurrency
  const { data: inboxRow, error: inboxErr } = await userClient
    .from("meeting_inbox")
    .select("id, meeting_id, updated_at, created_at")
    .eq("id", inbox_entry_id)
    .maybeSingle();

  if (inboxErr || !inboxRow) {
    return json({ error: "Inbox entry not found" }, 404);
  }

  // If the caller includes the meeting identifier, it must agree with the
  // authoritative inbox row. The atomic RPC remains the mutation boundary.
  if (typeof meeting_id === "string" && inboxRow.meeting_id !== meeting_id.toLowerCase()) {
    return json({ error: "Meeting and inbox entry do not match" }, 400);
  }
  const expectedUpdatedAt = inboxRow.updated_at || inboxRow.created_at;

  // Call the atomic RPC as the user
  const { data: rpcResult, error: rpcError } = await userClient.rpc(
    "assign_meeting_invitation_delegate",
    {
      p_meeting_inbox_id: inbox_entry_id,
      p_delegate_user_id: delegate_to_id,
      p_expected_updated_at: expectedUpdatedAt,
    },
  );

  if (rpcError) {
    const incidentId=reportEdgeFailure("delegate-meeting","DELEGATION_RPC_FAILED");
    return json({ error: "Delegation failed", incidentId }, 500);
  }

  if (rpcResult?.success === false) {
    return json({ error: rpcResult.error_code || "Delegation failed", detail: rpcResult.message || "" }, 400);
  }

  return json({ success: true, ...rpcResult });
}));
