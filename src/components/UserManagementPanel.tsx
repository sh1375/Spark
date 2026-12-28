import { useLiveData, LIVE_DATA } from '../shared/realtime/useLiveData';
import React, { lazy, Suspense, useState, useEffect, useRef, useCallback } from 'react';
import { Users, Search, Plus, RefreshCw, EllipsisVertical as MoreVertical, Download, Upload, EyeOff, CircleAlert as AlertCircle, Loader as Loader2, User } from 'lucide-react';
import { supabase } from '../lib/supabase';
import toast from 'react-hot-toast';
import * as XLSX from '../lib/xlsxCompat';
import type { AdminProfile, Panel, Props, ImportResult } from './UserManagement/types';
import { EXCEL_COLUMNS, emptyNew, menuItems } from './UserManagement/utils';
import { profileDateForExport } from './UserManagement/profileDateTransfer';
import { handleImportFile } from './UserManagement/importHandler';
import { AdminUserDeleteAction } from './AdminUserDeleteAction';
import { AdminOverviewCards } from './UserManagement/AdminOverviewCards';
import { SecurityStepUpDialog } from '../features/security-settings/components/SecurityStepUpDialog';
const ImportResultModal = lazy(() => import('./UserManagement/ImportResultModal').then((m) => ({ default: m.ImportResultModal })));
const UserPreviewPanel = lazy(() => import('./UserManagement/UserPreviewPanel').then((m) => ({ default: m.UserPreviewPanel })));
const UserProfileForm = lazy(() => import('./UserManagement/UserProfileForm').then((m) => ({ default: m.UserProfileForm })));
const PasswordPanel = lazy(() => import('./UserManagement/PasswordPanel').then((m) => ({ default: m.PasswordPanel })));
const DeactivatePanel = lazy(() => import('./UserManagement/DeactivatePanel').then((m) => ({ default: m.DeactivatePanel })));
const AccessPanel = lazy(() => import('./UserManagement/AccessPanel').then((m) => ({ default: m.AccessPanel })));
const RoleManagementPanel = lazy(() => import('./UserManagement/RoleManagementPanel').then((m) => ({ default: m.RoleManagementPanel })));
const ActivityPanel = lazy(() => import('./UserManagement/ActivityPanel').then((m) => ({ default: m.ActivityPanel })));
const LoginsPanel = lazy(() => import('./UserManagement/LoginsPanel').then((m) => ({ default: m.LoginsPanel })));
const UrlsPanel = lazy(() => import('./UserManagement/UrlsPanel').then((m) => ({ default: m.UrlsPanel })));
const UserRelationsPanel = lazy(() => import('./UserManagement/UserRelationsPanel').then((m) => ({ default: m.UserRelationsPanel })));
const PhoneSyncPanel = lazy(() => import('./UserManagement/PhoneSyncPanel').then((m) => ({ default: m.PhoneSyncPanel })));

import { useDismissOnOutsideClick } from '../shared/ui/useDismissOnOutsideClick';
import { usePermissions } from '../context/PermissionsContext';
import { AccessDenied } from '../features/permissions';

interface AdminCreateResponse {
  success?: boolean;
  user_id?: string;
  error?: string;
}

function adminCreateErrorMessage(error: string | undefined, status: number): string {
  if (error === 'AUTH_ACCESS_RESTRICTED') return 'نشست امنیتی اجازه ایجاد کاربر را ندارد. دوباره وارد شوید.';
  if (error === 'Admin access required') return 'فقط مدیر سامانه اجازه ایجاد کاربر جدید را دارد.';
  if (error) return error;
  if (status === 401 || status === 403) return 'مجوز ایجاد کاربر معتبر نیست. دوباره وارد شوید.';
  if (status === 404) return 'سرویس ایجاد کاربر روی سرور در دسترس نیست.';
  if (status >= 500) return 'سرویس ایجاد کاربر در سرور با خطا مواجه شد.';
  return 'ایجاد کاربر انجام نشد.';
}

export function UserManagementPanel({ currentUserId }: Props) {
  useLiveData(LIVE_DATA.people, async () => { await load(); });
  const { hasPermission } = usePermissions();
  const canManageAccess = hasPermission('config_users.users_list.permissions');
  const [profiles, setProfiles] = useState<AdminProfile[]>([]);
  const [panel, setPanel] = useState<Panel>('list');
  const [selectedUser, setSelectedUser] = useState<AdminProfile | null>(null);
  const [phoneChange, setPhoneChange] = useState<{ updated: AdminProfile; proofId: string } | null>(null);
  const [menuOpen, setMenuOpen] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState<ImportResult | null>(null);
  const importRef = useRef<HTMLInputElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const load = useCallback(async () => {
    const { data } = await supabase.from('profiles').select(
      'user_id, full_name, email, username, phone, organization, position, department, employee_id, hire_date, birth_date, gender, city, location, bio, national_id, avatar_url, is_admin, is_security_admin, security_role_version, is_active, is_hidden, account_status, created_at'
    ).neq('account_status', 'RETIRED').order('created_at', { ascending: false });
    if (data) setProfiles(data as AdminProfile[]);
  }, []);

  useEffect(() => { load(); }, [load]);

  useDismissOnOutsideClick(menuOpen !== null, menuRef, setMenuOpen);

  const openPanel = (p: Panel, user: AdminProfile) => {
    setSelectedUser(user);
    setPanel(p);
    setMenuOpen(null);
  };

  const goBack = () => { setPhoneChange(null); setPanel('list'); setSelectedUser(null); };

  const handleSaveUser = async (updated: AdminProfile, password?: string, phoneProof?: string) => {
    if (password) {
      const { data: { session } } = await supabase.auth.getSession();
      const token = session?.access_token;
      if (!token) {
        toast.error('نشست ورود معتبر نیست. لطفاً دوباره وارد شوید.');
        return;
      }

      try {
        const res = await fetch(
          `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/admin-users/create`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${token}`,
              'Apikey': import.meta.env.VITE_SUPABASE_ANON_KEY,
            },
            body: JSON.stringify({
              email: updated.email!.trim(),
              password,
              profile: {
                full_name: updated.full_name,
                username: updated.username || null,
                phone: updated.phone,
                organization: updated.organization,
                position: updated.position,
                department: updated.department,
                employee_id: updated.employee_id,
                hire_date: updated.hire_date,
                birth_date: updated.birth_date,
                gender: updated.gender,
                city: updated.city,
                location: updated.location,
                bio: updated.bio,
                national_id: updated.national_id,
              },
            }),
          },
        );

        const result = await res.json().catch(() => null) as AdminCreateResponse | null;
        if (!res.ok || result?.error || result?.success !== true) {
          console.error('[USER_CREATE] Request failed:', { status: res.status, result });
          toast.error(adminCreateErrorMessage(result?.error, res.status));
          return;
        }

        toast.success('کاربر ایجاد شد. سطح دسترسی را پس از ایجاد از بخش «مدیریت سطح دسترسی» تعیین کنید.');
        await load();
        goBack();
      } catch (error) {
        console.error('[USER_CREATE] Network/runtime error:', error);
        toast.error('ارتباط با سرویس ایجاد کاربر برقرار نشد. وضعیت Edge Functions را بررسی کنید.');
      }
    } else {
      const { data: { session } } = await supabase.auth.getSession();
      const token = session?.access_token;

      if (updated.phone !== selectedUser?.phone) {
        if (!token) { toast.error('نشست منقضی شده است'); return; }
        const caller = profiles.find(p => p.user_id === currentUserId);
        if (caller?.is_security_admin !== true || updated.user_id === currentUserId || selectedUser?.is_admin !== false || selectedUser?.is_security_admin !== false) {
          toast.error('تغییر شماره ورود فقط برای حساب عادی و توسط مدیر امنیت امکان‌پذیر است.');
          return;
        }
        try {
          const phoneRes = await fetch(
            `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/change-user-phone`,
            {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${token}`,
                'Apikey': import.meta.env.VITE_SUPABASE_ANON_KEY,
              },
              body: JSON.stringify({
                mode: phoneProof ? 'complete' : 'begin',
                user_id: updated.user_id, new_phone: updated.phone || '', proof_id: phoneProof,
              }),
            },
          );
          const phoneResult = await phoneRes.json();
          if (!phoneRes.ok || !phoneResult?.ok) {
            const issues: Record<string, string> = {
              STEP_UP_REQUIRED: 'تأیید امنیتی معتبر نیست؛ دوباره تلاش کنید.',
              PHONE_CHANGE_ACCESS: 'مجوز تغییر شماره ورود این حساب وجود ندارد.',
              PHONE_CHANGE_RATE_LIMITED: 'تعداد درخواست‌ها بیش از حد مجاز است. کمی صبر کنید.',
              PHONE_CHANGE_UNAVAILABLE: 'سرویس تأیید امنیتی موقتاً در دسترس نیست.',
              INVALID_PHONE: 'شماره موبایل معتبر نیست.',
            };
            toast.error(issues[phoneResult?.error] ?? 'تغییر امن شماره موبایل انجام نشد.');
            return;
          }
          if (!phoneProof) {
            if (typeof phoneResult.proof_id !== 'string') { toast.error('تأیید امنیتی در دسترس نیست.'); return; }
            setPhoneChange({ updated: { ...updated }, proofId: phoneResult.proof_id });
            return;
          }
        } catch {
          toast.error('ارتباط با سرویس تغییر امن شماره برقرار نشد.');
          return;
        }
      }

      const { error } = await supabase.from('profiles').update({
        full_name: updated.full_name,
        username: updated.username || null,
        organization: updated.organization,
        position: updated.position,
        department: updated.department,
        employee_id: updated.employee_id,
        hire_date: updated.hire_date,
        birth_date: updated.birth_date,
        gender: updated.gender,
        city: updated.city,
        location: updated.location,
        bio: updated.bio,
        national_id: updated.national_id,
        is_hidden: updated.is_hidden ?? false,
      }).eq('user_id', updated.user_id);
      if (error) { toast.error('خطا در ذخیره'); return; }
      toast.success('اطلاعات ذخیره شد');
      await load();
      goBack();
    }
  };

  const exportToExcel = async () => {
    const rows = profiles.map(p => {
      const row: Record<string, string> = {};
      EXCEL_COLUMNS.forEach(col => {
        const val = (p as any)[col.key];
        row[col.label] = ['birth_date', 'hire_date'].includes(col.key) ? profileDateForExport(val) : val === null || val === undefined ? '' : String(val);
      });
      return row;
    });
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'کاربران');
    await XLSX.writeFile(wb, `users_${new Date().toLocaleDateString('fa-IR').replace(/\//g, '-')}.xlsx`);
    toast.success(`${profiles.length} کاربر خروجی گرفته شد`);
  };

  const onImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    setImporting(true);
    await handleImportFile(file, async (result) => { await load(); setImportResult(result); }, () => setImporting(false));
  };

  const downloadTemplate = async () => {
    const headers = [...EXCEL_COLUMNS.map(c => c.label), 'رمز عبور'];
    const example = [
      'علی محمدی',
      'ali@example.com',
      'ali.mohammadi',
      '09123456789',
      '1234567890',
      'P001',
      'male',
      '1370/01/01',
      'تهران',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
    ];
    const ws = XLSX.utils.aoa_to_sheet([headers, example]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'قالب');
    await XLSX.writeFile(wb, 'users_template.xlsx');
    toast.success('قالب دانلود شد');
  };

  const filtered = profiles.filter(p =>
    !search || (p.full_name || '').includes(search) || (p.email || '').includes(search) || (p.department || '').includes(search)
  );

  const panelFallback = (
    <div className="flex min-h-48 items-center justify-center text-sm text-gray-400">در حال آماده‌سازی بخش کاربر...</div>
  );

  if (panel === 'preview' && selectedUser) {
    return <Suspense fallback={panelFallback}><UserPreviewPanel user={selectedUser} onBack={goBack} onEdit={() => setPanel('edit')} /></Suspense>;
  }
  if (panel === 'add') {
    return <Suspense fallback={panelFallback}><UserProfileForm title="افزودن کاربر جدید" profile={emptyNew} isNew onSave={handleSaveUser} onBack={goBack} /></Suspense>;
  }
  if (panel === 'edit' && selectedUser) {
    return <>
      <Suspense fallback={panelFallback}><UserProfileForm title="ویرایش اطلاعات کاربر" profile={selectedUser} isNew={false} onSave={handleSaveUser} onBack={goBack} /></Suspense>
      <SecurityStepUpDialog open={phoneChange !== null} purpose="account_security_change" nativeProofOnly
        title="تأیید تغییر شماره ورود" description={phoneChange ? `تغییر شماره ورود ${phoneChange.updated.full_name || 'کاربر'} به ${phoneChange.updated.phone || ''} نیازمند تأیید مجدد TOTP است.` : ''}
        confirmLabel="تأیید و ذخیره" onClose={() => setPhoneChange(null)}
        onSuccess={async () => {
          const pending = phoneChange;
          setPhoneChange(null);
          if (pending) await handleSaveUser(pending.updated, undefined, pending.proofId);
        }}
      />
    </>;
  }
  if (panel === 'password' && selectedUser) return <Suspense fallback={panelFallback}><PasswordPanel user={selectedUser} onBack={goBack} /></Suspense>;
  if (panel === 'deactivate' && selectedUser) return <Suspense fallback={panelFallback}><DeactivatePanel user={selectedUser} onBack={goBack} onDone={() => { load(); goBack(); }} /></Suspense>;
  if (panel === 'access' && selectedUser) return canManageAccess ? <Suspense fallback={panelFallback}><AccessPanel user={selectedUser} onBack={goBack} /></Suspense> : <AccessDenied onReturn={goBack} />;
  if (panel === 'roles' && selectedUser) return <Suspense fallback={panelFallback}><RoleManagementPanel user={selectedUser} currentUserId={currentUserId} onBack={goBack} onDone={async () => { await load(); goBack(); }} /></Suspense>;
  if (panel === 'relations' && selectedUser) return <Suspense fallback={panelFallback}><UserRelationsPanel user={selectedUser} onBack={goBack} allProfiles={profiles} /></Suspense>;
  if (panel === 'phonesync' && selectedUser) return <Suspense fallback={panelFallback}><PhoneSyncPanel user={selectedUser} onBack={goBack} /></Suspense>;
  if (panel === 'activity' && selectedUser) return <Suspense fallback={panelFallback}><ActivityPanel user={selectedUser} onBack={goBack} /></Suspense>;
  if (panel === 'logins' && selectedUser) return <Suspense fallback={panelFallback}><LoginsPanel user={selectedUser} onBack={goBack} /></Suspense>;
  if (panel === 'urls' && selectedUser) return <Suspense fallback={panelFallback}><UrlsPanel user={selectedUser} onBack={goBack} /></Suspense>;

  return (
    <div className="space-y-4" dir="rtl">
      {importResult && <Suspense fallback={null}><ImportResultModal result={importResult} onClose={() => setImportResult(null)} /></Suspense>}
      <AdminOverviewCards
        totalUsers={profiles.length}
        activeUsers={profiles.filter(p => p.is_active !== false).length}
      />
      <div className="flex items-center justify-between flex-wrap gap-3">
        <h3 className="font-bold text-gray-800 dark:text-white flex items-center gap-2">
          <Users className="w-5 h-5 text-blue-500" />فهرست کاربران
          <span className="text-sm font-normal text-gray-400">({profiles.length})</span>
        </h3>
        <div className="flex gap-2 flex-wrap">
          <div className="relative">
            <Search className="absolute right-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-gray-400" />
            <input value={search} onChange={e => setSearch(e.target.value)} placeholder="جستجو..."
              className="pr-9 pl-3 py-2 text-sm border border-gray-200 dark:border-gray-600 rounded-xl bg-white dark:bg-gray-700 text-gray-800 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500 w-44" />
          </div>
          <button onClick={load} className="p-2 rounded-xl bg-gray-100 dark:bg-gray-700 hover:bg-gray-200 dark:hover:bg-gray-600 text-gray-500 transition-colors" title="بارگذاری مجدد">
            <RefreshCw className="w-4 h-4" />
          </button>
          <button onClick={exportToExcel}
            className="flex items-center gap-1.5 px-3 py-2 bg-green-500 hover:bg-green-600 text-white rounded-xl text-sm font-medium transition-colors" title="خروجی اکسل">
            <Download className="w-4 h-4" />خروجی
          </button>
          <div className="relative">
            <input
              ref={importRef}
              type="file"
              accept=".xlsx,.xls"
              style={{ position: 'absolute', width: 1, height: 1, opacity: 0, overflow: 'hidden', zIndex: -1 }}
              onChange={onImportFile}
            />
            <button
              onClick={() => { importRef.current?.click(); }}
              disabled={importing}
              className="flex items-center gap-1.5 px-3 py-2 bg-amber-500 hover:bg-amber-600 disabled:opacity-60 text-white rounded-xl text-sm font-medium transition-colors" title="ورود دسته‌ای از اکسل">
              {importing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
              {importing ? 'در حال وارد کردن...' : 'وارد کردن'}
            </button>
          </div>
          <button onClick={downloadTemplate}
            className="flex items-center gap-1.5 px-3 py-2 bg-gray-100 dark:bg-gray-700 hover:bg-gray-200 dark:hover:bg-gray-600 text-gray-600 dark:text-gray-300 rounded-xl text-sm font-medium transition-colors" title="دانلود قالب اکسل">
            قالب
          </button>
          <button onClick={() => setPanel('add')}
            className="flex items-center gap-2 px-4 py-2 bg-blue-500 hover:bg-blue-600 text-white rounded-xl text-sm font-medium transition-colors">
            <Plus className="w-4 h-4" />افزودن کاربر
          </button>
        </div>
      </div>
      <div className="flex items-start gap-2 p-3 rounded-xl bg-amber-50 dark:bg-amber-900/20 border border-amber-100 dark:border-amber-800 text-xs text-amber-700 dark:text-amber-300">
        <AlertCircle className="w-3.5 h-3.5 flex-shrink-0 mt-0.5" />
        <span>برای وارد کردن دسته‌ای: ابتدا «قالب» را دانلود کنید، اطلاعات کاربران را پر کنید، سپس «وارد کردن» را بزنید. ستون‌های «ایمیل»، «نام کاربری» و «شماره موبایل» الزامی هستند — اگر رمز خالی باشد، کاربر باید از «بازیابی رمز» با کد یک‌بارمصرف موبایل رمز شخصی تعیین کند. نقش مدیریتی بعد از ایجاد کاربر از «مدیریت سطح دسترسی» تعیین می‌شود.</span>
      </div>

      <div className="bg-white dark:bg-gray-800 rounded-2xl border border-gray-100 dark:border-gray-700 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-gray-50 dark:bg-gray-700/50 text-right">
                <th className="px-4 py-3 text-xs font-semibold text-gray-500 dark:text-gray-400">کاربر</th>
                <th className="px-4 py-3 text-xs font-semibold text-gray-500 dark:text-gray-400">ایمیل / نام کاربری</th>
                <th className="px-4 py-3 text-xs font-semibold text-gray-500 dark:text-gray-400">واحد / سمت</th>
                <th className="px-4 py-3 text-xs font-semibold text-gray-500 dark:text-gray-400 text-center">سطح دسترسی</th>
                <th className="px-4 py-3 text-xs font-semibold text-gray-500 dark:text-gray-400 text-center">وضعیت</th>
                <th className="px-4 py-3 text-xs font-semibold text-gray-500 dark:text-gray-400 text-center">تاریخ ثبت</th>
                <th className="px-4 py-3 text-xs font-semibold text-gray-500 dark:text-gray-400 text-center">عملیات</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 dark:divide-gray-700">
              {filtered.map(p => (
                <tr key={p.user_id} onClick={() => openPanel('preview', p)}
                  className="hover:bg-gray-50 dark:hover:bg-gray-700/30 transition-colors cursor-pointer">
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-2.5">
                      <div className="w-9 h-9 rounded-xl overflow-hidden flex-shrink-0 bg-gradient-to-br from-teal-400 to-blue-500">
                        {p.avatar_url
                          ? <img src={p.avatar_url} alt="" className="w-full h-full object-cover" />
                          : <div className="w-full h-full flex items-center justify-center text-white text-xs font-bold">
                              {(p.full_name || p.email || '?').split(' ').map(w => w[0]).slice(0, 2).join('').toUpperCase()}
                            </div>}
                      </div>
                      <div>
                        <div className="font-medium text-gray-800 dark:text-white flex items-center gap-1 text-sm">
                          {p.full_name || '—'}
                          {p.user_id === currentUserId && <span className="text-xs bg-blue-100 dark:bg-blue-900/40 text-blue-600 dark:text-blue-300 px-1.5 py-0.5 rounded-full">شما</span>}
                          {p.is_hidden && <span className="text-xs bg-gray-200 dark:bg-gray-600 text-gray-600 dark:text-gray-300 px-1.5 py-0.5 rounded-full flex items-center gap-0.5"><EyeOff className="w-2.5 h-2.5" />مخفی</span>}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    <div className="text-gray-400 text-xs font-mono">{p.email}</div>
                    {p.username && <div className="text-xs text-teal-600 dark:text-teal-400 font-medium mt-0.5">@{p.username}</div>}
                  </td>
                  <td className="px-4 py-3 text-xs text-gray-500 dark:text-gray-400">
                    {p.department && <div className="font-medium">{p.department}</div>}
                    {p.position && <div className="text-gray-400">{p.position}</div>}
                    {!p.department && !p.position && '—'}
                  </td>
                  <td className="px-4 py-3 text-center">
                    {p.is_security_admin ? (
                      <span className="inline-flex px-2.5 py-1 rounded-full text-xs font-semibold bg-purple-100 dark:bg-purple-900/30 text-purple-700 dark:text-purple-300">Security Admin</span>
                    ) : p.is_admin ? (
                      <span className="inline-flex px-2.5 py-1 rounded-full text-xs font-semibold bg-blue-100 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300">Admin</span>
                    ) : (
                      <span className="inline-flex px-2.5 py-1 rounded-full text-xs font-medium bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300">کاربر عادی</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-center">
                    <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium ${p.is_active !== false ? 'bg-green-50 dark:bg-green-900/20 text-green-700 dark:text-green-400' : 'bg-red-50 dark:bg-red-900/20 text-red-600 dark:text-red-400'}`}>
                      <span className={`w-1.5 h-1.5 rounded-full ${p.is_active !== false ? 'bg-green-500' : 'bg-red-500'}`} />
                      {p.is_active !== false ? 'فعال' : 'غیرفعال'}
                    </span>
                    <p className="text-xs text-gray-400 mt-1">برای تغییر وضعیت حساب به بخش امنیت و دسترسی مراجعه کنید</p>
                  </td>
                  <td className="px-4 py-3 text-center text-xs text-gray-400">
                    {p.created_at ? new Date(p.created_at).toLocaleDateString('fa-IR') : '—'}
                  </td>
                  <td className="px-4 py-3 text-center">
                    <div className="flex items-center justify-center gap-1" onClick={e => e.stopPropagation()}>
                      {p.user_id !== currentUserId && (
                        <AdminUserDeleteAction userId={p.user_id} fullName={p.full_name} email={p.email} onDeleted={load} />
                      )}
                      <div className="relative inline-block" ref={menuOpen === p.user_id ? menuRef : undefined}>
                        <button
                          onClick={e => { e.stopPropagation(); setMenuOpen(menuOpen === p.user_id ? null : p.user_id); }}
                          className="p-1.5 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700 text-gray-500 dark:text-gray-400 transition-colors">
                          <MoreVertical className="w-4 h-4" />
                        </button>
                        {menuOpen === p.user_id && (
                          <div
                            className="absolute left-0 top-full mt-1 w-52 bg-white dark:bg-gray-800 rounded-2xl shadow-2xl border border-gray-100 dark:border-gray-700 z-50 overflow-hidden py-1"
                            onClick={e => e.stopPropagation()}>
                            {menuItems(p).filter(item => item.panel !== 'access' || canManageAccess).map(({ icon: Icon, label, panel: target, color }) => (
                              <button key={target} onClick={() => openPanel(target, p)}
                                className="w-full flex items-center gap-3 px-4 py-2.5 hover:bg-gray-50 dark:hover:bg-gray-700/50 transition-colors text-right">
                                <Icon className={`w-4 h-4 flex-shrink-0 ${color}`} />
                                <span className="text-sm text-gray-700 dark:text-gray-200">{label}</span>
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  </td>
                </tr>
              ))}
              {filtered.length === 0 && (
                <tr>
                  <td colSpan={7} className="py-14">
                    <div className="flex flex-col items-center gap-3 text-gray-400">
                      <User className="w-10 h-10 opacity-30" />
                      <p className="text-sm">{search ? `کاربری با عنوان «${search}» یافت نشد` : 'هنوز کاربری ثبت نشده است'}</p>
                      <button
                        onClick={() => setPanel('add')}
                        className="flex items-center gap-2 px-4 py-2 bg-blue-500 hover:bg-blue-600 text-white rounded-xl text-sm font-medium transition-colors"
                      >
                        <Plus className="w-4 h-4" />
                        {search ? 'افزودن کاربر جدید' : 'افزودن اولین کاربر'}
                      </button>
                    </div>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
