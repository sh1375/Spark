import { withCors } from "../_shared/cors.ts";
import { validPassword, bootstrapPassword } from "../_shared/passwordPolicy.ts";
import "jsr:@supabase/functions-js@2.111.0/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.112.3";
import { requireFullAuthAccess, deniedResponse } from "../_shared/requireFullAuthAccess.ts";
import { recordAccessDenial } from "../_shared/accessDenialAudit.ts";
import { normalizeIranPhone } from "../_shared/phone.ts";
import { boundedBusinessJson } from "../_shared/boundedBusinessJson.ts";

const corsHeaders = {
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
};

function maskPhone(phone: string): string {
  if (!phone || phone.length <= 4) return "***";
  return phone.slice(0, 3) + "****" + phone.slice(-4);
}

function maskEmail(email: string): string {
  if (!email || !email.includes("@")) return "***";
  const [local, domain] = email.split("@");
  return local.slice(0, 2) + "***@" + domain;
}

function adminClient() {
  return createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    { auth: { autoRefreshToken: false, persistSession: false } },
  );
}

Deno.serve(withCors(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 200, headers: corsHeaders });
  }

  const json = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), { status, headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control":"no-store" } });

  try {
    const supabase = adminClient();
    const url = new URL(req.url);
    const action = url.pathname.split("/").pop();

    if (req.method === "POST" && action === "register") {
      return json({ error: "REGISTRATION_FLOW_REPLACED" }, 410);
    }

    const authResult = await requireFullAuthAccess(req);
    if (!authResult.ok) return deniedResponse();
    const callerUserId = authResult.userId!;

    const { data: callerProfile, error: callerError } = await supabase
      .from("profiles").select("is_admin,is_security_admin,is_active,account_status").eq("user_id", callerUserId).maybeSingle();
    const passwordAction=req.method==="PUT"&&action==="password";
    if (callerError || callerProfile?.is_active !== true ||
        (passwordAction ? callerProfile.is_security_admin !== true || callerProfile.account_status !== "ACTIVE" : callerProfile.is_admin !== true)) {
      await recordAccessDenial(req, callerUserId, "ADMIN_REQUIRED");
      return json({ error: passwordAction ? "PASSWORD_RESET_ACCESS" : "Admin access required" }, 403);
    }

    if (req.method === "POST" && action === "create") {
      const { email, password: supplied, profile, activate_by_phone } = await req.json();
      const pending = activate_by_phone === true && supplied === undefined;
      if (pending && Deno.env.get("IMPORT_PHONE_ACTIVATION_READY") !== "true") {
        return json({ error: "IMPORT_ACTIVATION_UNAVAILABLE" }, 503);
      }
      if (pending) {
        const readiness = await supabase.rpc("spark_import_activation_ready");
        if (readiness.error || readiness.data !== true) {
          return json({ error: "IMPORT_ACTIVATION_UNAVAILABLE" }, 503);
        }
      }
      const password = pending ? bootstrapPassword() : supplied;
      if (typeof email !== "string" || typeof password !== "string" || !email.trim() || !password) {
        return json({ error: "ایمیل و رمز عبور الزامی است" }, 400);
      }
      if (!validPassword(password)) return json({ error: "رمز باید حداقل ۸ کاراکتر، حداکثر ۲۵۶ کاراکتر (۱۰۲۴ بایت UTF-8) و غیررایج باشد" }, 400);

      const trimmedEmail = email.trim().toLowerCase();
      const username = typeof profile?.username === "string" ? profile.username.trim() : "";
      const rawPhone = typeof profile?.phone === "string" ? profile.phone.trim() : "";
      const normalizedPhone = normalizeIranPhone(rawPhone);

      if (!username) return json({ error: "نام کاربری الزامی است" }, 400);
      if (!normalizedPhone) return json({ error: "شماره موبایل معتبر الزامی است" }, 400);

      const normalizedUsername = username.toLowerCase();

      const { data: existingUsername, error: usernameLookupError } = await supabase
        .from("profiles")
        .select("user_id")
        .eq("normalized_username", normalizedUsername)
        .maybeSingle();
      if (usernameLookupError) return json({ error: "ACCOUNT_LOOKUP_FAILED" }, 503);
      if (existingUsername) return json({ error: "این نام کاربری قبلاً استفاده شده است" }, 400);

      const { data: existingEmail, error: emailLookupError } = await supabase
        .from("profiles")
        .select("user_id")
        .eq("normalized_email", trimmedEmail)
        .maybeSingle();
      if (emailLookupError) return json({ error: "ACCOUNT_LOOKUP_FAILED" }, 503);
      if (existingEmail) return json({ error: "این ایمیل قبلاً ثبت شده است" }, 400);

      const canonicalPhone = `+${normalizedPhone}`;
      const { data: existingPhone, error: phoneLookupError } = await supabase
        .from("profiles")
        .select("user_id")
        .eq("normalized_phone", canonicalPhone)
        .maybeSingle();
      if (phoneLookupError) return json({ error: "ACCOUNT_LOOKUP_FAILED" }, 503);
      if (existingPhone) return json({ error: "این شماره موبایل قبلاً ثبت شده است" }, 400);

      const createParams: Record<string, unknown> = {
        email: trimmedEmail,
        password,
        email_confirm: true,
        phone: canonicalPhone,
        phone_confirm: true,
        user_metadata: {
          full_name: profile?.full_name || "",
          username,
          email: trimmedEmail,
          phone: canonicalPhone,
          first_name: profile?.first_name || "",
          last_name: profile?.last_name || "",
          organization: profile?.organization || "",
          position: profile?.position || "",
          department: profile?.department || "",
          employee_id: profile?.employee_id || "",
          hire_date: profile?.hire_date || "",
          birth_date: profile?.birth_date || "",
          gender: profile?.gender || "",
          city: profile?.city || "",
          location: profile?.location || "",
          bio: profile?.bio || "",
          national_id: profile?.national_id || "",
        },
        app_metadata: {
          ...(pending ? { spark_pending_activation: true } : {}),
          registration_flow: "admin_created_v1",
          provisioned_by: callerUserId,
          provision_is_admin: false,
        },
      };

      const { data: userData, error: createErr } = await supabase.auth.admin.createUser(
        createParams as Parameters<typeof supabase.auth.admin.createUser>[0],
      );

      if (createErr) {
        console.error("[admin-users/create] auth.admin.createUser failed");
        if (createErr.message?.includes("already been registered") || createErr.message?.includes("already exists")) {
          return json({ error: "ایمیل، نام کاربری یا شماره موبایل قبلاً ثبت شده است" }, 400);
        }
        return json({ error: "خطا در ایجاد حساب کاربری" }, 400);
      }

      const userId = userData?.user?.id;
      if (!userId) return json({ error: "PROVISIONING_OUTCOME_UNKNOWN" }, 503);
      // Retry only the read, never creation or destructive compensation.
      const readProfile = async () => {
        try {
          return await supabase.from("profiles")
            .select("user_id, account_status, registration_source")
            .eq("user_id", userId).maybeSingle();
        } catch {
          return { data: null, error: { message: "PROFILE_READ_UNAVAILABLE" } };
        }
      };
      let { data: verifyProfile, error: verifyProfileError } = await readProfile();
      if (verifyProfileError || !verifyProfile) {
        ({ data: verifyProfile, error: verifyProfileError } = await readProfile());
      }

      if (verifyProfileError || !verifyProfile || verifyProfile.registration_source !== "admin_created") {
        const code = verifyProfileError
          ? "PROFILE_VERIFICATION_READ_FAILED"
          : !verifyProfile
          ? "PROFILE_NOT_FOUND"
          : "PROFILE_SOURCE_MISMATCH";
        // Preserve the Auth identity for reconciliation. Profile state can change after this read.
        console.error("[admin-users/create] lifecycle profile verification failed", code, userId);
        return json({ error: "پروفایل کاربر به‌صورت صحیح ایجاد نشد", code, user_id: userId }, 500);
      }

      if (profile?.hire_date) {
        const { error: hireDateError } = await supabase
          .from("profiles")
          .update({ hire_date: profile.hire_date })
          .eq("user_id", userId);
        if (hireDateError) {
          console.error("[admin-users/create] hire_date update failed");
          return json({ error: "PROFILE_METADATA_UPDATE_FAILED", code: "PROFILE_METADATA_UPDATE_FAILED", user_id: userId }, 500);
        }
      }

      try {
        await supabase.from("audit_log").insert({
          user_id: callerUserId,
          module: "security",
          action: "user_create",
          entity_name: "user",
          entity_id: userId,
          details: `Created user. Email: ${maskEmail(trimmedEmail)}, Phone: ${maskPhone(normalizedPhone)}`,
          severity: "info",
        });
      } catch { /* best-effort audit */ }

      return json({ success: true, user_id: userId });
    }

    if (passwordAction) {
      const parsed=await boundedBusinessJson(req,4096);
      if(!parsed.ok)return json({error:"INVALID_REQUEST"},parsed.status);
      const body=parsed.value;
      const user_id=body.user_id;
      const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      if(typeof user_id!=="string"||!uuid.test(user_id))return json({error:"INVALID_REQUEST"},400);
      const userClient=authResult.userClient!;
      // Begin never accepts, stores or hashes the proposed password. The
      // challenge binds exactly this password-reset action and target account.
      if(body.mode==="begin"){
        if("password" in body)return json({error:"INVALID_REQUEST"},400);
        const {data,error}=await userClient.rpc("spark_begin_admin_password_reset_v1",{p_target:user_id});
        if(error)return json({error:"PASSWORD_RESET_UNAVAILABLE"},503);
        if(data?.ok!==true)return json({error:data?.error==="PASSWORD_RESET_RATE_LIMITED"?"PASSWORD_RESET_RATE_LIMITED":"PASSWORD_RESET_ACCESS"},data?.error==="PASSWORD_RESET_RATE_LIMITED"?429:403);
        return json({success:true,proof_id:data.proof_id});
      }
      if(body.mode!=="complete"||typeof body.proof_id!=="string"||!uuid.test(body.proof_id))return json({error:"STEP_UP_REQUIRED"},403);
      const password=body.password;
      if(!validPassword(password))return json({error:"رمز باید حداقل ۸ کاراکتر، حداکثر ۲۵۶ کاراکتر و غیررایج باشد"},400);
      const {data:approval,error:approvalError}=await userClient.rpc("spark_consume_admin_password_reset_v1",{p_target:user_id,p_proof:body.proof_id});
      if(approvalError)return json({error:"PASSWORD_RESET_UNAVAILABLE"},503);
      if(approval?.ok!==true)return json({error:approval?.error==="PASSWORD_RESET_ACCESS"?"PASSWORD_RESET_ACCESS":"STEP_UP_REQUIRED"},403);

      // Verify privilege hierarchy once more immediately before the Auth write.
      // GoTrue v2.200.0 adminUserUpdate invokes UpdatePassword(tx,nil), clearing
      // recovery tokens and all target sessions in the Auth transaction.
      const {data:latestCaller,error:latestCallerError}=await supabase.from("profiles").select("is_security_admin,is_active,account_status").eq("user_id",callerUserId).maybeSingle();
      const {data:targetProfile,error:targetError}=await supabase.from("profiles").select("is_admin,is_security_admin,is_active,account_status").eq("user_id",user_id).maybeSingle();
      if(latestCallerError||targetError||callerUserId===user_id||
         latestCaller?.is_security_admin!==true||latestCaller.is_active!==true||latestCaller.account_status!=="ACTIVE"||
         targetProfile?.is_admin!==false||targetProfile.is_security_admin!==false||targetProfile.is_active!==true||targetProfile.account_status!=="ACTIVE"){
        return json({error:"PASSWORD_RESET_ACCESS"},403);
      }

      const { error } = await supabase.auth.admin.updateUserById(user_id, { password });
      if (error) return json({ error: "خطا در تغییر رمز عبور" }, 400);

      try {
        await supabase.from("audit_log").insert({
          user_id: callerUserId,
          module: "security",
          action: "admin_password_change",
          entity_name: "user",
          entity_id: user_id,
          details: "Admin changed user password",
          severity: "warning",
        });
      } catch { /* best-effort audit */ }

      return json({ success: true });
    }

    return json({ error: "Not found" }, 404);
  } catch (error) {
    console.error("[admin-users] unhandled error");
    return json({ error: "خطا در پردازش درخواست" }, 500);
  }
}));
