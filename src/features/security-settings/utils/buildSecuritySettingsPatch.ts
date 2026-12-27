import type { SecuritySettings, SecuritySettingsPatch } from '../types/securitySettings';

export type SecuritySettingsSection = 'login' | 'mfa' | 'all';
const MFA_PATCHABLE_KEYS = new Set<keyof SecuritySettingsPatch>([
  'mfa_policy','allow_totp_mfa','custom_mfa_enabled','custom_mfa_required',
  'custom_mfa_allowed_factors','custom_mfa_challenge_ttl_seconds','custom_mfa_max_resends',
  'custom_mfa_max_attempts','custom_mfa_grant_lifetime_minutes',
]);

const PATCHABLE_KEYS: (keyof SecuritySettingsPatch)[] = [
  'username_login',
  'email_login',
  'phone_login',
  'mfa_policy',
  'registration_enabled',
  'registration_requires_admin_approval',
  'require_profile_completion',
  'allow_totp_mfa',
  'session_idle_timeout_minutes',
  'session_absolute_lifetime_minutes',
  'max_active_sessions',
  'session_management_enabled',
  'session_heartbeat_interval_seconds',
  'lock_threshold',
  'lock_duration_minutes',
  'progressive_lock_enabled',
  'progressive_lock_schedule',
  'recovery_enabled',
  'unified_recovery_enabled',
  'recovery_otp_ttl_seconds',
  'recovery_max_attempts',
  'recovery_reset_token_ttl_seconds',
  'custom_mfa_enabled',
  'custom_mfa_required',
  'custom_mfa_allowed_factors',
  'custom_mfa_challenge_ttl_seconds',
  'custom_mfa_max_resends',
  'custom_mfa_max_attempts',
  'custom_mfa_grant_lifetime_minutes',
];

function valuesEqual(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((value, index) => value === b[index]);
  }
  return a === b;
}

export function buildSecuritySettingsPatch(
  serverState: SecuritySettings,
  draftState: SecuritySettings,
  section: SecuritySettingsSection = 'all'
): SecuritySettingsPatch {
  const patch: SecuritySettingsPatch = {};

  for (const key of PATCHABLE_KEYS) {
    if (section !== 'all' && MFA_PATCHABLE_KEYS.has(key) !== (section === 'mfa')) continue;
    const serverVal = serverState[key];
    const draftVal = draftState[key];

    if (!valuesEqual(serverVal, draftVal)) {
      (patch as Record<string, unknown>)[key] = draftVal;
    }
  }

  return patch;
}

export function isPatchEmpty(patch: SecuritySettingsPatch): boolean {
  return Object.keys(patch).length === 0;
}
