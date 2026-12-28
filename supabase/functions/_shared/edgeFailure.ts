// Safe error events: no exception strings, stack traces, headers, query, user data or secrets.
const resources = new Set(["admin-delete-user","admin-retire-user","admin-user-lifecycle","admin-users","auth-health-check","auth-send-sms-hook","avatar-upload","backup-data","bale-link-generate","bale-safir-admin","bale-webhook","bank-sso-admin","bulk-sync-profile-phones","change-user-phone","chat-attachment-upload","check-auth-env-secrets","check-phone-password-reset-runtime","complete-phone-password-reset","csp-report","custom-mfa","delegate-meeting","external-call-alert-worker","external-call-inbound","management-dashboard","meeting-notification-worker","messenger-proxy","minutes-attachment-cleanup","minutes-attachment-upload","native-account-flow","note-reminder-worker","password-login","phone-orphan-repair","portal-asset-upload","process-decision-due-overdue","process-minutes-reminders","process-notification-outbox","pwa-push-config","pwa-push-worker","rahyab-sms","request-phone-login-otp","request-phone-login-otp-v2","request-phone-password-reset-otp","request-public-registration-otp","restore-backup","scheduler-dispatch","send-bale-message","send-daily-meetings","send-sms","session-management","spark-ai","spark-health","start-external-call","sync-profile-phone-to-auth","task-attachment-upload","telegram-link-generate","telegram-send-photo","telegram-webhook","unified-recovery","username-login","verify-phone-login-otp","verify-phone-login-otp-v2","verify-phone-password-reset-otp","verify-public-registration-otp"]);
const codes = new Set(["ATTACHMENT_BEGIN_FAILED","AUDIT_WRITE_FAILED","AUTH_DELETE_FAILED","AUTH_RELEASE_FAILED","AUTH_UPDATE_FAILED","CLAIM_FAILED","CONFIG_FAILED","DELEGATION_RPC_FAILED","DELETE_FAILED","IDEMPOTENCY_FAILED","LIFECYCLE_UPDATE_FAILED","MATERIALIZE_FAILED","PROVIDER_CONFIG_FAILED","QUEUE_FAILED","QUEUE_REJECTED","RETIRE_FINALIZE_PENDING","RETIRE_PREPARE_FAILED","ROW_FAILED","RPC_FAILED","SYNC_FAILED","UNEXPECTED_FAILURE","UNHANDLED_EXCEPTION"]);
export function edgeResource(req: Request): string {
  try {
    const parts = new URL(req.url).pathname.split("/").filter(Boolean);
    const slug = parts[0] === "functions" && parts[1] === "v1" ? parts[2] : parts[0];
    if (slug && resources.has(slug)) return slug;
  } catch { /* never expose request URL */ }
  return "edge";
}
export function reportEdgeFailure(resource: string, event: string): string {
  const incidentId = crypto.randomUUID();
  try {
    console.error(JSON.stringify({ timestamp: new Date().toISOString(), severity: "error", component: resources.has(resource) ? resource : "edge", event: codes.has(event) ? event : "UNHANDLED_EXCEPTION", incidentId }));
  } catch { /* an unavailable log sink must never disclose details or turn failure into success */ }
  return incidentId;
}
