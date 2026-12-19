export type CustomMfaFactor = 'totp' | 'sms' | 'bale' | 'email' | 'recovery';

export interface CustomMfaChallengeResponse {
  ok: boolean;
  challenge_id?: string;
  expires_at?: string;
  factor_type?: Exclude<CustomMfaFactor, 'totp' | 'recovery'>;
  error?: string;
}

export interface CustomMfaGrantResponse {
  ok: boolean;
  grant_expires_at?: string;
  error?: string;
}
