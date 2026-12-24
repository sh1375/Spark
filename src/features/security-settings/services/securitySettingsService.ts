import { supabase } from '../../../lib/supabase';
import type {
  SecurityConsoleState,
  SecuritySettingsPatch,
  SecurityErrorCode,
} from '../types/securitySettings';
import { mapSecurityError } from '../types/securitySettings';

export async function loadSecurityConsoleState(): Promise<SecurityConsoleState> {
  const { data, error } = await supabase.rpc('get_auth_security_console_state' as never) as unknown as { data: unknown; error: { message?: string } | null };

  if (error) {
    return {
      ok: false,
      settings: {} as never,
      impact: {} as never,
      recent_history: [],
      error: 'UNKNOWN_SECURITY_ERROR',
    };
  }

  if (!data || (data as { ok?: boolean }).ok === false) {
    const errCode = (data as { error?: string })?.error;
    if (errCode === 'UNAUTHORIZED' || errCode === 'SESSION_INVALID' || errCode === 'SECURITY_ADMIN_REQUIRED' || errCode === 'SETTINGS_NOT_FOUND') {
      return {
        ok: false,
        settings: {} as never,
        impact: {} as never,
        recent_history: [],
        error: errCode,
      };
    }
    return {
      ok: false,
      settings: {} as never,
      impact: {} as never,
      recent_history: [],
      error: 'UNKNOWN_SECURITY_ERROR',
    };
  }

  return data as unknown as SecurityConsoleState;
}

export interface SaveSecuritySettingsParams {
  expectedVersion: number;
  patch: SecuritySettingsPatch;
}

export interface SaveResult {
  ok: boolean;
  error?: SecurityErrorCode;
  currentVersion?: number;
}

export async function saveSecuritySettingsPatch(
  params: SaveSecuritySettingsParams
): Promise<SaveResult> {
  const rpcResult = await (supabase as unknown as {
    rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { message?: string } | null }>;
  }).rpc('set_auth_security_settings_patch', {
    p_expected_version: params.expectedVersion,
    p_patch: params.patch,
    // The deployed RPC requires an audit description. Never attribute a motive to the operator.
    p_change_reason: 'ثبت خودکار: به‌روزرسانی تنظیمات امنیت و دسترسی',
  });
  const { data, error } = rpcResult;

  if (error) {
    return { ok: false, error: 'UNKNOWN_SECURITY_ERROR' };
  }

  if (!data || (data as { ok?: boolean }).ok === false) {
    const errCode = (data as { error?: string })?.error;
    if (errCode === 'SESSION_INVALID') {
      return { ok: false, error: 'SESSION_INVALID' };
    }
    return {
      ok: false,
      error: mapSecurityError(errCode),
    };
  }

  return {
    ok: true,
    currentVersion: (data as { new_version?: number }).new_version ?? undefined,
  };
}

export interface MalformedPhoneRecord {
  auth_user_id: string;
  email: string | null;
  phone: string | null;
  created_at: string;
  last_sign_in_at: string | null;
  deleted_at: string | null;
  normalized_phone: string | null;
  has_real_email: boolean;
  has_phone: boolean;
}

export interface MalformedPhoneRecordsResult {
  ok: boolean;
  records: MalformedPhoneRecord[];
  error?: string;
}

export interface ClearMalformedPhoneResult {
  ok: boolean;
  error?: string;
  user_deleted?: boolean;
}

export async function loadMalformedPhoneRecords(): Promise<MalformedPhoneRecordsResult> {
  const rpcResult = await (supabase as unknown as {
    rpc: (fn: string) => Promise<{ data: unknown; error: { message?: string } | null }>;
  }).rpc('list_malformed_phone_records');

  if (rpcResult.error) {
    return {
      ok: false,
      records: [],
      error: rpcResult.error.message || 'MALFORMED_PHONE_LIST_FAILED',
    };
  }

  if (!Array.isArray(rpcResult.data)) {
    return { ok: false, records: [], error: 'MALFORMED_PHONE_LIST_INVALID_RESPONSE' };
  }

  return {
    ok: true,
    records: rpcResult.data as MalformedPhoneRecord[],
  };
}

export async function clearMalformedPhoneRecord(userId: string): Promise<ClearMalformedPhoneResult> {
  const rpcResult = await (supabase as unknown as {
    rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { message?: string } | null }>;
  }).rpc('clear_malformed_phone_record', {
    p_user_id: userId,
  });

  if (rpcResult.error) {
    return {
      ok: false,
      error: rpcResult.error.message || 'MALFORMED_PHONE_CLEAR_FAILED',
    };
  }

  if (!rpcResult.data || typeof rpcResult.data !== 'object' || Array.isArray(rpcResult.data)) {
    return { ok: false, error: 'MALFORMED_PHONE_CLEAR_INVALID_RESPONSE' };
  }

  return rpcResult.data as ClearMalformedPhoneResult;
}

export interface LockedAccountRecord {
  user_id: string;
  full_name: string | null;
  email: string | null;
  username: string | null;
  phone: string | null;
  account_status: string;
  locked_until: string | null;
  lock_type: 'admin' | 'temporary';
  lock_level: number;
  failure_count: number;
  last_failure_at: string | null;
}

export interface LockedAccountsResult {
  ok: boolean;
  records: LockedAccountRecord[];
  error?: string;
}

export interface UnlockLockedAccountResult {
  ok: boolean;
  error?: string;
  user_id?: string;
  previous_status?: string;
  previous_locked_until?: string | null;
  failure_counter_reset_at?: string;
}

export async function loadLockedAccounts(): Promise<LockedAccountsResult> {
  const rpcResult = await (supabase as unknown as {
    rpc: (fn: string) => Promise<{ data: unknown; error: { message?: string } | null }>;
  }).rpc('list_locked_accounts');

  if (rpcResult.error) {
    return {
      ok: false,
      records: [],
      error: rpcResult.error.message || 'LOCKED_ACCOUNTS_LIST_FAILED',
    };
  }

  if (!Array.isArray(rpcResult.data)) {
    return { ok: false, records: [], error: 'LOCKED_ACCOUNTS_LIST_INVALID_RESPONSE' };
  }

  return {
    ok: true,
    records: rpcResult.data as LockedAccountRecord[],
  };
}

export async function unlockLockedAccount(userId: string): Promise<UnlockLockedAccountResult> {
  const rpcResult = await (supabase as unknown as {
    rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { message?: string } | null }>;
  }).rpc('security_admin_unlock_account', {
    p_user_id: userId,
  });

  if (rpcResult.error) {
    return {
      ok: false,
      error: rpcResult.error.message || 'ACCOUNT_UNLOCK_FAILED',
    };
  }

  if (!rpcResult.data || typeof rpcResult.data !== 'object' || Array.isArray(rpcResult.data)) {
    return { ok: false, error: 'ACCOUNT_UNLOCK_INVALID_RESPONSE' };
  }

  return rpcResult.data as UnlockLockedAccountResult;
}
