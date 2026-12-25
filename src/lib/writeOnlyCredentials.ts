// Explicit field list prevents accidental copying of metadata or old secrets
// into the write payload. Empty means preserve on existing records.
export function writeOnlyCredentialPatch<K extends string>(
  keys: readonly K[], values: Partial<Record<K, string>>, clear: ReadonlySet<K>, existing: boolean,
): Partial<Record<K, string>> {
  const patch: Partial<Record<K, string>> = {};
  for (const key of keys) {
    const value = values[key];
    if (clear.has(key)) {
      if (value) throw new Error('CONFLICTING_SECRET_ACTION');
      patch[key] = '';
    } else if (typeof value === 'string' && value.length > 0) patch[key] = value;
    else if (!existing) patch[key] = '';
  }
  return patch;
}

export const SMS_CREDENTIAL_FIELDS = ['api_key', 'username', 'password', 'token'] as const;
export type SmsCredentialField = typeof SMS_CREDENTIAL_FIELDS[number];
export const SOCIAL_CREDENTIAL_FIELDS = ['bot_token', 'webhook_secret', 'redis_url', 'ext_supabase_service_key'] as const;
export type SocialCredentialField = typeof SOCIAL_CREDENTIAL_FIELDS[number];
