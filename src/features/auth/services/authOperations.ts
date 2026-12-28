import { validPassword } from "../../../../supabase/functions/_shared/passwordPolicy.ts";
import { supabase, signOutSpark } from '../../../lib/supabase';

export interface PasswordAuthCredentials {
  email: string;
  password: string;
}

export interface SignUpWithPasswordInput
  extends PasswordAuthCredentials {
  emailRedirectTo: string;
}

export type AuthUserIdChangeListener =
  (
    userId: string | null
  ) => void;

export async function getCurrentAuthUserId():
  Promise<string | null> {
  const {
    data: { user },
  } = await supabase.auth.getUser();

  return user?.id ?? null;
}

export async function signUpWithPassword(
  input: SignUpWithPasswordInput
): Promise<string | null> {
  if (!validPassword(input.password)) throw new Error("رمز باید حداقل ۸ کاراکتر، حداکثر ۲۵۶ کاراکتر (۱۰۲۴ بایت UTF-8) و غیررایج باشد");
  const { data, error } =
    await supabase.auth.signUp({
      email: input.email,
      password: input.password,
      options: {
        emailRedirectTo:
          input.emailRedirectTo,
      },
    });

  if (error) {
    throw error;
  }

  return data.user?.id ?? null;
}

export async function signInWithPassword(
  credentials: PasswordAuthCredentials
): Promise<string | null> {
  const { data, error } =
    await supabase.auth
      .signInWithPassword({
        email: credentials.email,
        password: credentials.password,
      });

  if (error) {
    throw error;
  }

  return data.user?.id ?? null;
}

export async function updateCurrentUserPassword(
  password: string,
  currentPassword: string
): Promise<void> {
  if (!currentPassword || !validPassword(password)) throw new Error('رمز فعلی یا رمز جدید نامعتبر است؛ رمز جدید باید حداقل ۸ کاراکتر، حداکثر ۲۵۶ کاراکتر (۱۰۲۴ بایت UTF-8) و غیررایج باشد');
  if (import.meta.env.VITE_AUTH_CURRENT_PASSWORD_ENFORCED !== 'true') {
    throw new Error('تأیید رمز فعلی در سرور هنوز فعال نشده است');
  }
  const { error } =
    await supabase.auth.updateUser({
      current_password: currentPassword,
      password,
    });

  if (error) {
    throw error;
  }

  // Successful current-password proof terminates every previous native
  // session, including this one. Existing boundary clears persisted auth,
  // browser data and Realtime before the fresh login; server revocation is
  // authoritative even if the now-revoked token cannot call /logout again.
  await signOutSpark('local');
}

export async function signOutCurrentUser():
  Promise<void> {
  await signOutSpark('local');
}

export function subscribeToAuthUserIdChanges(
  listener:
    AuthUserIdChangeListener
): () => void {
  const {
    data: { subscription },
  } = supabase.auth.onAuthStateChange(
    (_event, session) => {
      listener(
        session?.user.id ?? null
      );
    }
  );

  return () => {
    subscription.unsubscribe();
  };
}
