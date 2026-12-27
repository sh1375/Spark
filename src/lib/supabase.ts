import { nativeCodeConfig } from '../features/auth/services/nativePasswordCode';
import { createClient } from '@supabase/supabase-js';
import { Database } from '../types/supabaseExtensions';
import { browserSessionIdentity, purgeBrowserSession, clearBrowserNotifications, finishLocalLogout, SESSION_ENDING_EVENT } from './sessionBoundary';

// Spark is deployed behind reverse proxies and must not depend on a fixed
// internal IP or public DNS name. In the browser, Supabase APIs are always
// reached through the same origin that served the frontend. The reverse-proxy
// chain then routes /auth, /rest, /storage, /realtime and /functions internally.
// Purge the old app-managed remembered identifier on both application and Auth origins.
// Browser/password-manager autofill remains available through standard autocomplete.
try {
  for (const key of Array.from({length:localStorage.length},(_,i)=>localStorage.key(i)).filter((v):v is string=>v!==null)){
    if (['spark_login_identifier','spark_login_method','spark_call_intent'].includes(key) ||
        ['urgent_dismissed_','dismissed_mentions_conv_','dismissed_mentions_ch_'].some(prefix=>key.startsWith(prefix)) ||
        (key.startsWith('spark:task-view:')&&!key.startsWith('spark:task-view:v2:'))) localStorage.removeItem(key);
  }
  sessionStorage.removeItem('selectedMinuteId');
} catch { /* storage unavailable */ }
const supabaseUrl = window.location.origin;
const isolatedAuthOrigin = nativeCodeConfig()?.authOrigin === window.location.origin;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string;

function getSafeStorage(): Storage | undefined {
  try {
    localStorage.setItem('__test__', '1');
    localStorage.removeItem('__test__');
    return localStorage;
  } catch {
    return undefined;
  }
}

export const supabase = createClient<Database>(supabaseUrl, supabaseAnonKey, {
  auth: {
    persistSession: !isolatedAuthOrigin,
    storageKey: 'meeting-manager-auth',
    storage: isolatedAuthOrigin ? undefined : getSafeStorage(),
    autoRefreshToken: !isolatedAuthOrigin,
    detectSessionInUrl: !isolatedAuthOrigin,
    flowType: 'implicit',
    debug: false,
  },
  global: {
    headers: {
      'X-Client-Info': 'meeting-manager'
    }
  },
  db: {
    schema: 'public'
  }
});

// Test Supabase connectivity using the SDK (avoids CORS issues with raw fetch)
export const testSupabaseConnection = async (): Promise<boolean> => {
  try {
    console.log('Testing Supabase connection to:', supabaseUrl);

    // Use the Supabase SDK to check health - this goes through the proper client
    const { error } = await supabase.from('profiles').select('id').limit(1);

    // If we get any response (even "no rows"), the connection works
    // Only a network/auth error means connection failed
    if (error && (error.code === 'PGRST' || error.message?.includes('CORS') || error.message?.includes('Failed to fetch') || error.message?.includes('NetworkError'))) {
      console.error('Supabase connectivity test failed:', error);
      return false;
    }

    console.log('Supabase connection test successful');
    return true;
  } catch (error: any) {
    console.error('Supabase connectivity test failed:', error.message);
    return false;
  }
};

// Helper function to check if user is authenticated
export const isAuthenticated = async () => {
  try {
    const { data: { session }, error } = await supabase.auth.getSession();
    if (error) {
      await signOutSpark('local');
      return false;
    }

    if (!session) {
      return false;
    }

    const { data: { user }, error: refreshError } = await supabase.auth.getUser();
    if (refreshError || !user) {
      await signOutSpark('local');
      return false;
    }

    return true;
  } catch (error) {
    await signOutSpark('local');
    return false;
  }
};

// Helper function to ensure profile exists
export const ensureProfile = async (userId: string, email: string) => {
  try {
    const { data, error } = await supabase
      .from('profiles')
      .select('id')
      .eq('user_id', userId)
      .maybeSingle();

    if (error && error.code !== 'PGRST116') {
      throw error;
    }

    if (!data) {
      const defaultProfile = {
        user_id: userId,
        email: email,
        full_name: '',
        phone: '',
        organization: '',
        position: '',
        location: '',
        bio: '',
        avatar_url: '',
        telegram_token: '',
        telegram_chat_id: '',
        webhook_url: '',
        google_calendar_token: null,
        is_admin: false
      };

      // ignoreDuplicates: true means if a profile was already created during
      // registration (with a real full_name), we don't overwrite it with empty values
      const { error: createError } = await supabase
        .from('profiles')
        .upsert([defaultProfile], { onConflict: 'user_id', ignoreDuplicates: true });

      if (createError) throw createError;
    }

    return true;
  } catch (error) {
    console.error('Error ensuring profile:', error);
    return false;
  }
};

// Enhanced error handling middleware with better CORS messaging
export const handleSupabaseError = (error: any) => {
  console.error('Supabase error details:', {
    message: error.message,
    code: error.code,
    status: error.status,
    name: error.name
  });
  
  // Network connectivity and CORS issues
  if (error.message === 'Failed to fetch' || 
      error.name === 'TypeError' && error.message.includes('fetch') ||
      error.code === 'NETWORK_ERROR' ||
      error.name === 'AbortError' ||
      error.message?.includes('CORS') ||
      error.message?.includes('cross-origin')) {
    
    return new Error('خطا در اتصال به سرور. لطفاً تنظیمات CORS در پنل Supabase را بررسی کنید');
  }
  
  // Authentication issues
  if (error.message === 'session_not_found' ||
      error.code === 'refresh_token_not_found' ||
      error.message?.includes('Invalid Refresh Token')) {
    void signOutSpark('local');
    return new Error('نشست شما منقضی شده است. لطفاً دوباره وارد شوید');
  }
  
  // Invalid credentials
  if (
    error.message?.includes('Invalid login credentials') ||
    error.message?.toLowerCase().includes('invalid login') ||
    error.code === 'invalid_credentials' ||
    error.message?.includes('Invalid email or password') ||
    error.message?.includes('Email not found') ||
    (error.status === 400 && error.message?.toLowerCase().includes('invalid'))
  ) {
    return new Error('ایمیل یا رمز عبور اشتباه است');
  }
  
  // Email not confirmed
  if (error.message?.includes('Email not confirmed')) {
    return new Error('لطفاً ابتدا ایمیل خود را تایید کنید');
  }
  
  // User already exists
  if (error.message?.includes('already registered') || error.message?.includes('User already registered')) {
    return new Error('این ایمیل قبلاً ثبت شده است');
  }
  
  // Rate limiting
  if (error.message?.includes('rate limit') || error.status === 429) {
    return new Error('تعداد درخواست‌ها بیش از حد مجاز است. لطفاً چند دقیقه صبر کنید');
  }
  
  // Server errors
  if (Number(error.status) >= 500) {
    return new Error('خطای سرور. لطفاً چند لحظه صبر کرده و دوباره تلاش کنید');
  }
  
  // Default error
  return error.message ? new Error(error.message) : new Error('خطای نامشخص رخ داده است');
};


let activeIdentity: string | null | undefined;
let ending = false;
let logoutPromise: Promise<boolean> | null = null;
export function isSparkSessionEnding(): boolean { return ending; }
function beginSessionBoundary(clearAuth: boolean) {
  ending = true;
  purgeBrowserSession(clearAuth, true);
  window.dispatchEvent(new Event(SESSION_ENDING_EVENT));
}
function reloadBoundary() {
  // Replace rather than adding an authenticated history entry. A complete
  // document replacement also destroys module caches, transient drafts and DOM.
  void Promise.race([clearBrowserNotifications(), new Promise<void>(resolve => window.setTimeout(resolve, 2000))])
    .finally(() => window.location.replace('/'));
}
/** Local cleanup is unconditional. A false result means server revoke was not
 * confirmed (for example offline), not that the old local session remains. */
export function signOutSpark(scope: 'local' | 'global' = 'local'): Promise<boolean> {
  if (logoutPromise) return logoutPromise;
  if (ending) return Promise.resolve(false);
  const endingIdentity = activeIdentity;
  beginSessionBoundary(false); // Preserve token until native revoke has been attempted.
  logoutPromise = finishLocalLogout(
    () => supabase.auth.signOut({ scope }),
    () => {
      // A newer native session may have been established while the original
      // logout was awaiting its server response. Its credentials must not be
      // deleted by this old UI cleanup. Never restore credentials or grant
      // access here: the new document still bootstraps through the server.
      const newerSession = typeof endingIdentity === 'string' &&
        typeof activeIdentity === 'string' && activeIdentity !== endingIdentity;
      if (!newerSession) {
        activeIdentity = null;
        purgeBrowserSession(true, true);
      } else {
        purgeBrowserSession(false, true);
      }
      void supabase.auth.stopAutoRefresh();
      supabase.realtime.disconnect();
      reloadBoundary();
    },
  );
  return logoutPromise;
}

// Covers native sign-out/revocation, other tabs and switching native sessions.
// Never call async GoTrue methods while inside its auth callback lock.
supabase.auth.onAuthStateChange((event, session) => {
  const identity = browserSessionIdentity(session);
  const previous = activeIdentity;
  activeIdentity = identity;
  if (ending) return;
  if (!identity) {
    if (previous || event === 'SIGNED_OUT' || (event as string) === 'USER_DELETED') {
      beginSessionBoundary(true);
      queueMicrotask(() => { supabase.realtime.disconnect(); reloadBoundary(); });
    } else {
      purgeBrowserSession(false, false);
      void clearBrowserNotifications(() => activeIdentity === null && !ending);
    }
  } else if (previous && previous !== identity) {
    // Preserve the new session token, but never let it inherit the prior UI/data.
    beginSessionBoundary(false);
    queueMicrotask(() => { supabase.realtime.disconnect(); reloadBoundary(); });
  }
});
