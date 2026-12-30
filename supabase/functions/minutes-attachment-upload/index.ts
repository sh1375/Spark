import { reportEdgeFailure } from "../_shared/edgeFailure.ts";
import { inspectBusinessAttachment } from "../_shared/businessAttachmentScan.ts";
import { extension } from "../_shared/chatPolicy.ts";
import { validateMinutesPayload } from "../_shared/minutesPayload.ts";
import { withCors } from "../_shared/cors.ts";
import "jsr:@supabase/functions-js@2.111.0/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2.111.0";
import { requireFullAuthAccess, deniedResponse } from "../_shared/requireFullAuthAccess.ts";

const corsHeaders = {
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

Deno.serve(withCors(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 200, headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return json({ error: "Method not allowed" }, 405);
  }

  const deadline=performance.now()+110_000;
  const authResult = await requireFullAuthAccess(req);
  if (!authResult.ok) return deniedResponse();

  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

  // Bound multipart input even if Content-Length is absent or misleading.
  const MAX_FILE = 20 * 1024 * 1024;
  const MAX_BODY = MAX_FILE + 128 * 1024;
  const mediaType = req.headers.get("content-type") ?? "";
  if (!/^multipart\/form-data;\s*boundary=/i.test(mediaType)) {
    return json({ error: "INVALID_INPUT" }, 415);
  }
  const claimed = req.headers.get("content-length");
  if (claimed !== null && (!/^\d+$/.test(claimed) || Number(claimed) > MAX_BODY)) {
    return json({ error: "INVALID_SIZE" }, 413);
  }
  let form: FormData;
  try {
    if (!req.body) return json({ error: "INVALID_INPUT" }, 400);
    const reader = req.body.getReader();
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BODY) {
        await reader.cancel();
        return json({ error: "INVALID_SIZE" }, 413);
      }
      chunks.push(new Uint8Array(value));
    }
    form = await new Response(new Blob(chunks), {
      headers: { "Content-Type": mediaType },
    }).formData();
  } catch {
    return json({ error: "INVALID_INPUT" }, 400);
  }
  const metadata = form.get("metadata");
  const file = form.get("file");
  if (form.getAll("metadata").length !== 1 || form.getAll("file").length !== 1 ||
      typeof metadata !== "string" || metadata.length > 32 * 1024 || !(file instanceof File)) {
    return json({ error: "INVALID_INPUT" }, 400);
  }
  if (file.size < 1 || file.size > MAX_FILE) return json({ error: "INVALID_SIZE" }, 413);
  let body: {
    minute_id: string;
    agenda_result_id?: string | null;
    decision_id?: string | null;
    original_filename: string;
    mime_type: string;
    size_bytes: number;
    description?: string | null;
    attachment_kind?: string;
    revision_number?: number | null;
  };
  try { body = JSON.parse(metadata); } catch { return json({ error: "INVALID_INPUT" }, 400); }
  if (!body || typeof body !== "object" || typeof body.minute_id !== "string" ||
      typeof body.original_filename !== "string" || typeof body.mime_type !== "string" ||
      body.original_filename !== file.name || body.size_bytes !== file.size) {
    return json({ error: "INVALID_INPUT" }, 400);
  }
  // Reject malformed byte-content before making a pending DB row or Storage write.
  let bytes: Uint8Array;
  try { bytes = new Uint8Array(await file.arrayBuffer()); } catch { return json({ error: "INVALID_INPUT" }, 400); }
  if (!validateMinutesPayload(body.original_filename, body.mime_type, file.type, bytes)) {
    return json({ error: "INVALID_FORMAT" }, 415);
  }
  // Read-only preflight uses exactly the reviewed begin RPC's management,
  // target and published-state authorization, not merely read visibility.
  const {data:eligible,error:eligibilityErr}=await authResult.userClient!.rpc("spark_minutes_attachment_preflight_v1",{
    p_minute_id:body.minute_id,p_agenda_result_id:body.agenda_result_id??null,p_decision_id:body.decision_id??null
  });
  if(eligibilityErr)return json({error:"UNAVAILABLE"},503);
  if(eligible!==true)return json({error:"ACCESS"},403);
  // Existing begin RPC below remains the definitive fresh write authorization.
  const scanned=await inspectBusinessAttachment(bytes,extension(body.original_filename),body.mime_type,deadline);
  if(!scanned.ok)return json({error:scanned.code},scanned.status);
  // Existing begin RPC validates the owner/target, publication state, extension and MIME,
  // and derives the trusted storage path. No caller-supplied path is accepted.
  const adminClient = createClient(supabaseUrl, serviceRoleKey);

  // Run begin RPC as the user (via authResult.userClient) so auth.uid() resolves correctly
  const { data: beginData, error: beginErr } = await authResult.userClient!.rpc(
    "begin_minutes_attachment_upload",
    {
      p_minute_id: body.minute_id,
      p_agenda_result_id: body.agenda_result_id ?? null,
      p_decision_id: body.decision_id ?? null,
      p_original_filename: body.original_filename,
      p_mime_type: body.mime_type,
      p_size_bytes: body.size_bytes,
      p_description: body.description ?? null,
      p_attachment_kind: body.attachment_kind ?? "general",
      p_revision_number: body.revision_number ?? null,
    },
  );
  if (beginErr || !beginData) {
    const incidentId=reportEdgeFailure("minutes-attachment-upload","ATTACHMENT_BEGIN_FAILED");
    return json({ error: "begin_failed", incidentId }, 400);
  }
  const { attachment_id, storage_path } = beginData as {
    attachment_id: string;
    storage_path: string;
  };

  // Use only the server-generated path and server credentials in headers; deny overwrite.
  // Leave pending row/object to the existing stale cleanup process on ambiguity.
  if (typeof attachment_id !== "string" || typeof storage_path !== "string" || !storage_path) {
    return json({ error: "begin_failed" }, 500);
  }
  if (!authResult.userId) return deniedResponse();
  const { data: quota, error: quotaErr } = await adminClient.rpc("spark_reserve_attachment_storage_v1",{
    p_actor:authResult.userId,p_bucket:"minutes-attachments",p_path:storage_path,p_bytes:file.size
  });
  if (quotaErr) return json({error:"UNAVAILABLE"},503);
  if (quota!==true) return json({error:"QUOTA"},429);
  const { error: upErr } = await adminClient.storage
    .from("minutes-attachments")
    .upload(storage_path, file, {
      contentType: body.mime_type,
      cacheControl: "0",
      upsert: false,
    });
  if (upErr) return json({ error: "upload_failed" }, 503);
  return json({ attachment_id }, 200);
}));
