import { isValidPhone, normalizePhone } from "./phone.ts";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const externalEvents = new Set(["invite","change","cancel","informee_invite","informee_change","informee_cancel"]);
type Db = { from: (table: string) => any };
type Scope = { ok: true } | { ok: false; status: 400 | 403 | 503; code: string };
const denied: Scope = { ok: false, status: 403, code: "SMS_OBJECT_DENIED" };
const invalid: Scope = { ok: false, status: 400, code: "INVALID_REQUEST" };
const unavailable: Scope = { ok: false, status: 503, code: "SMS_SCOPE_UNAVAILABLE" };
const valid: Scope = { ok: true };

function names(value: unknown): Set<string> {
  const clean = (x:string)=>x.trim().replace(/\s+/g," ");
  return new Set(Array.isArray(value)?value.filter((x):x is string=>typeof x==="string").map(clean):[]);
}

// Service workers and server-resolved retry receipts do not use this browser route.
// The full-auth caller is authenticated before this boundary. Do not fetch any
// recipient's phone or use an elevated client to read an arbitrary meeting.
export async function authorizeBrowserSms(
  mode: "dispatch" | "external", body: Record<string, unknown>, actorId: string,
  directory: Db, user: Db,
): Promise<Scope> {
  if (!uuid.test(actorId) || typeof body.category !== "string" || !body.category
      || body.category.length > 80 || typeof body.eventType !== "string" || !body.eventType
      || body.eventType.length > 100) return invalid;
  const meetingId = body.meetingId;
  if (meetingId != null && (typeof meetingId !== "string" || !uuid.test(meetingId))) return invalid;
  if (mode === "external" && (body.category !== "meeting" || !meetingId || !externalEvents.has(body.eventType))) return denied;

  try {
    let meeting: any = null;
    const invitationResponse = mode === "dispatch" && body.category === "meeting"
      && (body.eventType === "meeting_confirmed" || body.eventType === "meeting_declined");
    if (invitationResponse) {
      // Declining may remove the actor's meeting visibility; use the verified
      // persisted invitation, never caller-asserted participant information.
      if (typeof meetingId !== "string" || typeof body.targetUserId !== "string" || !uuid.test(body.targetUserId)) return invalid;
      const invitation=await directory.from("meeting_inbox").select("status,delegated_by_user_id")
        .eq("meeting_id",meetingId).eq("user_id",actorId).maybeSingle();
      if(invitation.error)return unavailable;
      const expectedStatus=body.eventType==="meeting_confirmed"?"accepted":"declined";
      if(invitation.data?.status!==expectedStatus)return denied;
      const identity=await directory.from("meetings").select("id,user_id").eq("id",meetingId).maybeSingle();
      if(identity.error)return unavailable;
      if(!identity.data || (body.targetUserId!==identity.data.user_id &&
          body.targetUserId!==invitation.data.delegated_by_user_id))return denied;
    } else if (meetingId) {
      // The JWT-scoped client enforces the application's existing meeting RLS.
      const result = await user.from("meetings")
        .select("id,user_id,external_participants,external_informees")
        .eq("id",meetingId).maybeSingle();
      if (result.error) return unavailable;
      meeting = result.data;
      if (!meeting) return denied;
    }
    if (mode === "dispatch") {
      const targetId = body.targetUserId;
      if (typeof targetId !== "string" || !uuid.test(targetId)) return invalid;
      const profiles = await directory.from("profiles")
        .select("user_id,organization,is_active,is_hidden").in("user_id",[actorId,targetId]);
      if (profiles.error) return unavailable;
      const actor = profiles.data?.find((p:any)=>p.user_id===actorId);
      const target = profiles.data?.find((p:any)=>p.user_id===targetId);
      if (actor?.is_active!==true || target?.is_active!==true) return denied;
      if (actorId===targetId) return valid;
      // Match the existing create_notification organization boundary. Hidden
      // targets cannot be discovered by requesting SMS delivery.
      if (target.is_hidden===true || typeof actor.organization!=="string" ||
          !actor.organization.trim() || actor.organization!==target.organization) return denied;
      return valid;
    }

    // The calendar browser is the only external-recipient caller. Prevent a
    // participant or other reader of a meeting from sending SMS on its behalf.
    if (meeting?.user_id!==actorId) return denied;
    const mobiles = body.mobiles;
    if (!Array.isArray(mobiles)||mobiles.length<1||mobiles.length>600||
        mobiles.some(m=>typeof m!=="string"||m.length>32||!isValidPhone(m))) return invalid;
    const requested = new Set(mobiles.map(normalizePhone));
    if(requested.has(""))return invalid;
    const related = names(body.eventType.startsWith("informee_")?meeting.external_informees:meeting.external_participants);
    const cancellation = body.eventType==="cancel"||body.eventType==="informee_cancel";
    // Existing edit flows may send cancellation after removal. Keep those
    // working for the owner's saved contacts, but never accept arbitrary phones.
    const allowed = new Set<string>();
    for (let offset=0;offset<10000;offset+=500) {
      const result = await user.from("contacts_email").select("name,phone")
        .eq("user_id",actorId).order("id").range(offset,offset+499);
      if (result.error || !Array.isArray(result.data)) return unavailable;
      for(const row of result.data) {
        if(typeof row.phone!=="string"||typeof row.name!=="string")continue;
        if(!cancellation&&!related.has(row.name.trim().replace(/\s+/g," ")))continue;
        const phone=normalizePhone(row.phone);
        if(phone&&requested.has(phone))allowed.add(phone);
      }
      if(allowed.size===requested.size)return valid;
      if(result.data.length<500)break;
    }
    return denied;
  } catch { return unavailable; }
}
