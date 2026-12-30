import { useState } from 'react';
import { KeyRound, Loader as Loader2, CircleAlert as AlertCircle } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import toast from 'react-hot-toast';
import type { AdminProfile } from './types';
import { DetailPanel } from './DetailPanel';
import { SecurityStepUpDialog } from '../../features/security-settings/components/SecurityStepUpDialog';

function PasswordPanel({ user, onBack }: { user: AdminProfile; onBack: () => void }) {
  const [saving, setSaving] = useState(false);
  const [proofId, setProofId] = useState<string | null>(null);

  const handleRequest = async (proof?: string) => {
    setSaving(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const token = session?.access_token;
      if (!token) {
        toast.error('نشست ورود معتبر نیست. لطفاً دوباره وارد شوید.');
        return;
      }

      const res = await fetch(
        `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/admin-users/password`,
        {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${token}`,
            'Apikey': import.meta.env.VITE_SUPABASE_ANON_KEY,
          },
          body: JSON.stringify(proof ? { mode: 'complete', user_id: user.user_id, proof_id: proof } : { mode: 'begin', user_id: user.user_id }),
        }
      );
      const result = await res.json().catch(() => ({}));
      if (!res.ok || result.error) {
        const messages: Record<string, string> = {
          PASSWORD_RESET_ACCESS: 'درخواست بازیابی فقط برای حساب عادی و توسط مدیر امنیت مجاز است.',
          STEP_UP_REQUIRED: 'تأیید امنیتی معتبر نیست؛ دوباره تلاش کنید.',
          PASSWORD_RESET_UNAVAILABLE: 'سرویس تأیید امنیتی موقتاً در دسترس نیست.',
          PASSWORD_RECOVERY_UNAVAILABLE: 'بازیابی رمز فعال نیست یا شماره تلفن تأییدشده برای این حساب ثبت نشده است.',
          PASSWORD_RESET_RATE_LIMITED: 'تعداد درخواست‌ها بیش از حد مجاز است؛ کمی صبر کنید.',
        };
        toast.error(messages[result.error] || 'خطا در ثبت درخواست بازیابی');
        return;
      }

      if (!proof) {
        if (typeof result.proof_id !== 'string') { toast.error('تأیید امنیتی آماده نیست.'); return; }
        setProofId(result.proof_id);
        return;
      }
      if (result.recovery_requested !== true) { toast.error('ثبت درخواست تأیید نشد.'); return; }
      toast.success('درخواست بازیابی رمز در اعلان‌های کاربر ثبت شد.');
      onBack();
    } catch {
      toast.error('خطا در ثبت درخواست بازیابی');
    } finally {
      setSaving(false);
    }
  };

  return (
    <DetailPanel title="درخواست بازیابی رمز عبور" icon={KeyRound} iconColor="text-amber-500" user={user} onBack={onBack}>
      <SecurityStepUpDialog open={proofId !== null} purpose="account_security_change" nativeProofOnly
        title="تأیید درخواست بازیابی" description="ثبت درخواست بازیابی رمز این حساب نیازمند تأیید مجدد TOTP مدیر امنیت است."
        confirmLabel="تأیید و ثبت درخواست" onClose={() => setProofId(null)}
        onSuccess={async () => { const proof = proofId; setProofId(null); if (proof) await handleRequest(proof); }} />
      <div className="bg-white dark:bg-gray-800 rounded-2xl border border-gray-100 dark:border-gray-700 p-4 sm:p-6 space-y-4 min-w-0">
        <div className="bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-700 rounded-xl p-3 flex items-start gap-2 text-sm text-amber-700 dark:text-amber-400">
          <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
          <p>مدیر رمز کاربر را تعیین نمی‌کند. درخواست فقط در اعلان‌های سامانه برای کاربر ثبت می‌شود. رمز فعلی و نشست‌ها تا زمانی که خود کاربر مراحل بازیابی از طریق تلفن ثبت‌شده را کامل کند، تغییر نمی‌کنند.</p>
        </div>
        <p className="text-sm text-gray-600 dark:text-gray-300">اگر کاربر امکان ورود ندارد، از او بخواهید گزینه «فراموشی رمز عبور» را در صفحه رسمی ورود سامانه انتخاب کند. هیچ رمز، کد تأیید یا پیوند محرمانه‌ای از این قسمت در اختیار مدیر قرار نمی‌گیرد.</p>

        <div className="flex flex-col sm:flex-row gap-3 pt-2">
          <button type="button" onClick={() => void handleRequest()}
            disabled={saving || proofId !== null}
            className="w-full sm:w-auto flex items-center justify-center gap-2 px-6 py-2.5 bg-amber-500 hover:bg-amber-600 disabled:opacity-60 text-white rounded-xl text-sm font-medium transition">
            {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <KeyRound className="w-4 h-4" />}
            {saving ? 'در حال ثبت...' : 'ثبت درخواست بازیابی'}
          </button>
          <button type="button" onClick={onBack} disabled={saving}
            className="w-full sm:w-auto px-5 py-2.5 bg-gray-100 dark:bg-gray-700 hover:bg-gray-200 dark:hover:bg-gray-600 disabled:opacity-60 text-gray-700 dark:text-gray-300 rounded-xl text-sm transition">
            انصراف
          </button>
        </div>
      </div>
    </DetailPanel>
  );
}

export { PasswordPanel };
