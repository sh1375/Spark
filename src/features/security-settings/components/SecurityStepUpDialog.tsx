import { useState, useEffect, useCallback } from 'react';
import { KeyRound, Loader as Loader2, Check, X } from 'lucide-react';
import {
  listCurrentUserTotpFactors,
  performTotpStepUp,
  verifyTotpFactor,
  validateTotpCode,
  type TotpFactor,
  type StepUpPurpose,
} from '../../auth/services/mfaOperations';

export interface SecurityStepUpDialogProps {
  open: boolean;
  purpose: StepUpPurpose;
  /** A dedicated server-side challenge consumes the fresh native generation instead of a generic grant. */
  nativeProofOnly?: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  onClose: () => void;
  onSuccess: () => void | Promise<void>;
}

export function SecurityStepUpDialog({
  open,
  purpose,
  nativeProofOnly = false,
  title,
  description,
  confirmLabel,
  onClose,
  onSuccess,
}: SecurityStepUpDialogProps) {
  const [factors, setFactors] = useState<TotpFactor[]>([]);
  const [selectedFactorId, setSelectedFactorId] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loadingFactors, setLoadingFactors] = useState(false);

  const loadFactors = useCallback(async () => {
    setLoadingFactors(true);
    try {
      const allFactors = await listCurrentUserTotpFactors();
      const verified = allFactors.filter((f) => f.status === 'verified');
      setFactors(verified);
      if (verified.length === 1) {
        setSelectedFactorId(verified[0].id);
      } else {
        setSelectedFactorId(null);
      }
    } catch {
      setError('برنامه احراز هویت پیدا نشد.');
    } finally {
      setLoadingFactors(false);
    }
  }, []);

  useEffect(() => {
    if (!open) {
      setCode('');
      setError(null);
      setSelectedFactorId(null);
      setFactors([]);
      return;
    }

    void loadFactors();
  }, [open, loadFactors]);

  const handleVerify = useCallback(async () => {
    const validCode = validateTotpCode(code);
    if (!validCode) {
      setError('کد واردشده معتبر نیست.');
      return;
    }
    if (!selectedFactorId) {
      setError('برنامه احراز هویت انتخاب نشده است.');
      return;
    }

    setError(null);
    setBusy(true);
    try {
      if (nativeProofOnly) {
        await verifyTotpFactor(selectedFactorId, validCode);
      } else {
        const result = await performTotpStepUp({
          factorId: selectedFactorId,
          code: validCode,
          purpose,
        });
        if (!result.ok) {
          setError('احراز هویت دومرحله‌ای ناموفق بود. دوباره تلاش کنید.');
          return;
        }
      }

      setCode('');
      await onSuccess();
    } catch {
      setError('خطا در احراز هویت.');
    } finally {
      setBusy(false);
    }
  }, [code, selectedFactorId, purpose, nativeProofOnly, onSuccess]);

  const handleClose = useCallback(() => {
    if (busy) return;

    setCode('');
    setError(null);
    onClose();
  }, [busy, onClose]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[300] flex items-center justify-center bg-black/50" dir="rtl">
      <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-2xl max-w-md w-full mx-4 p-6 space-y-5">
        <div className="flex items-center justify-between">
          <h3 className="text-lg font-bold text-gray-800 dark:text-white flex items-center gap-2">
            <KeyRound className="w-5 h-5 text-blue-500" />
            {title}
          </h3>
          <button type="button" onClick={handleClose} disabled={busy} aria-disabled={busy} className="p-1.5 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700 text-gray-400 disabled:opacity-50 disabled:pointer-events-none">
            <X className="w-4 h-4" />
          </button>
        </div>

        <p className="text-sm text-gray-500 dark:text-gray-400">
          {description}
        </p>

        {loadingFactors ? (
          <div className="flex justify-center py-8">
            <Loader2 className="w-8 h-8 text-blue-500 animate-spin" />
          </div>
        ) : factors.length === 0 ? (
          <div className="p-4 bg-amber-50 dark:bg-amber-900/20 rounded-xl text-sm text-amber-700 dark:text-amber-300">
            برای این عملیات ابتدا TOTP را در پروفایل خود فعال کنید.
          </div>
        ) : (
          <>
            {factors.length > 1 && (
              <div>
                <label className="text-xs text-gray-500 dark:text-gray-400 mb-2 block">
                  انتخاب برنامه احراز هویت
                </label>
                <select
                  value={selectedFactorId ?? ''}
                  onChange={(e) => setSelectedFactorId(e.target.value)}
                  className="w-full px-4 py-2.5 rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-800 dark:text-white text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                >
                  <option value="">انتخاب کنید</option>
                  {factors.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.friendlyName ?? 'بدون نام'} — {new Date(f.createdAt).toLocaleDateString('fa-IR')}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div>
              <input
                type="text"
                inputMode="numeric"
                maxLength={6}
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="کد ۶ رقمی"
                className="w-full text-center text-2xl tracking-[0.5em] font-mono px-4 py-3 rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-800 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                dir="ltr"
              />
            </div>

            {error && <p className="text-sm text-red-500 text-center">{error}</p>}

            <div className="flex gap-3">
              <button
                type="button"
                onClick={handleVerify}
                disabled={busy || code.length !== 6 || !selectedFactorId}
                className="flex-1 flex items-center justify-center gap-2 px-5 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-sm font-medium transition-colors disabled:opacity-50"
              >
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
                {confirmLabel}
              </button>
              <button
                type="button"
                onClick={handleClose}
                disabled={busy}
                aria-disabled={busy}
                className="px-5 py-2.5 bg-gray-200 hover:bg-gray-300 dark:bg-gray-700 dark:hover:bg-gray-600 text-gray-700 dark:text-gray-300 rounded-xl text-sm font-medium transition-colors disabled:opacity-50"
              >
                انصراف
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
