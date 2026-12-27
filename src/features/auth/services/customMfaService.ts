import { supabase } from '../../../lib/supabase';
import { exchangeSmsMfaProof } from './smsExchangeClient';
import type { CustomMfaChallengeResponse, CustomMfaFactor, CustomMfaGrantResponse } from '../types/customMfa';

async function invoke<T>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke('custom-mfa', { body });
  if (error || !data) throw new Error('MFA_OPERATION_FAILED');
  return data as T;
}

export interface CustomMfaReadiness {
  ok: boolean;
  mfa_enabled?: boolean;
  allowed_factors?: string[];
  supported_factors?: string[];
  sms_ready?: boolean;
  edge_pepper_ready?: boolean;
  readiness?: 'disabled' | 'not_ready' | 'misconfigured' | 'ready' | string;
  error?: string;
}

export interface SmsMfaEnrollmentResponse {
  ok: boolean;
  factor_id?: string;
  challenge_id?: string;
  expires_at?: string;
  error?: string;
}

export function createCustomMfaChallenge(factorType: Exclude<CustomMfaFactor, 'totp' | 'recovery'>): Promise<CustomMfaChallengeResponse> {
  return invoke<CustomMfaChallengeResponse>({ mode: 'create', factor_type: factorType });
}

export async function verifyCustomMfaChallenge(challengeId: string, code: string): Promise<CustomMfaGrantResponse> {
  const result = await invoke<CustomMfaGrantResponse & {exchange_proof?: string}>({ mode: 'verify', challenge_id: challengeId, code });
  if (!result.ok) return {ok:false,error:result.error};
  if (!result.exchange_proof) throw new Error('MFA_EXCHANGE_FAILED');
  await exchangeSmsMfaProof(result.exchange_proof, {
    publicApiKey: import.meta.env.VITE_SUPABASE_ANON_KEY as string,
    request: (input, init) => fetch(input, init),
    getAccessToken: async () => (await supabase.auth.getSession()).data.session?.access_token ?? null,
    saveSession: async (credentials) => {
      const {data,error} = await supabase.auth.setSession(credentials);
      return !error && Boolean(data.session);
    },
  });
  return {ok:true};
}

export function verifyCustomMfaRecovery(code: string): Promise<CustomMfaGrantResponse> {
  return invoke<CustomMfaGrantResponse>({ mode: 'recovery', code });
}

export function resendCustomMfaChallenge(challengeId: string): Promise<{ ok: boolean; error?: string }> {
  return invoke<{ ok: boolean; error?: string }>({ mode: 'resend', challenge_id: challengeId });
}

export function enrollSmsFactor(): Promise<SmsMfaEnrollmentResponse> {
  return invoke<SmsMfaEnrollmentResponse>({ mode: 'enroll_sms' });
}

export function loadCustomMfaReadiness(): Promise<CustomMfaReadiness> {
  return invoke<CustomMfaReadiness>({ mode: 'readiness' });
}

export function checkBaleLinkStatus(baleNonce: string): Promise<{ ok: boolean; factor_id?: string }> {
  return invoke<{ ok: boolean; factor_id?: string }>({ mode: 'enroll_bale', bale_nonce: baleNonce });
}

export function disableCustomMfaFactor(factorType: CustomMfaFactor): Promise<{ ok: boolean }> {
  return invoke<{ ok: boolean }>({ mode: 'disable', factor_type: factorType });
}

export function regenerateRecoveryCodes(): Promise<{ ok: boolean; codes: string[]; code_count: number }> {
  return invoke<{ ok: boolean; codes: string[]; code_count: number }>({ mode: 'regenerate_recovery' });
}
