import { useState } from 'react';
import { Bot, Send, Smartphone, MessagesSquare } from 'lucide-react';
import { ChannelCard } from './SocialNotifications/ChannelCard';
import { BaleSafirPanel } from './SocialNotifications/BaleSafirPanel';
import { BaleMiniAppPanel } from './SocialNotifications/BaleMiniAppPanel';
import { usePermissions, useSecurityAdmin } from '../context/PermissionsContext';
import { configTheme } from './PortalConfig/configTheme';

const panels = [
  { key: 'bale', label: 'بازوی بله', description: 'اتصال بازو، اعلان‌ها و آزمون پیام', icon: Bot },
  { key: 'safir', label: 'سفیر بله', description: 'ارسال پیام با شماره موبایل', icon: Send },
  { key: 'miniapp', label: 'مینی‌اپ بله', description: 'پیکربندی و پیش‌نمایش مینی‌اپ', icon: Smartphone },
  { key: 'telegram', label: 'تلگرام', description: 'اعلان‌ها و اتصال بازو', icon: MessagesSquare },
] as const;
type Panel = typeof panels[number]['key'];

export function SocialNotificationsPanel() {
  const { isAdmin } = usePermissions();
  const isSecurityAdmin = useSecurityAdmin();
  const available = panels.filter(p => p.key === 'safir' ? isSecurityAdmin : p.key === 'miniapp' ? isAdmin : true);
  const [active, setActive] = useState<Panel>('bale');
  return (
    <div className="min-w-0 space-y-4" dir="rtl">
      <section className={configTheme.card} aria-label="یکپارچه‌سازی پیام‌رسان‌ها">
        <div className={configTheme.header}>
          <MessagesSquare className="h-5 w-5 shrink-0 text-violet-600 dark:text-violet-300" />
          <div className="min-w-0">
            <h3 className={configTheme.title}>شبکه‌های اجتماعی و پیام‌رسان‌ها</h3>
            <p className={configTheme.muted}>روش ارتباط را انتخاب کنید. تنظیمات و آزمون هر سرویس مستقل است.</p>
          </div>
        </div>
        <div className="grid min-w-0 grid-cols-2 gap-2 p-3 sm:grid-cols-4" role="group" aria-label="سرویس پیام‌رسان">
          {available.map(({ key, label, description, icon: Icon }) => (
            <button type="button" key={key} aria-pressed={active === key} onClick={() => setActive(key)}
              className={'flex min-h-20 min-w-0 flex-col items-start gap-1 rounded-xl border p-3 text-right transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400 ' +
                (active === key ? 'border-violet-400 bg-violet-50 dark:border-violet-500 dark:bg-violet-900/30' : 'border-slate-200 bg-white hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800')}>
              <span className="flex items-center gap-1.5 text-xs font-bold text-slate-800 dark:text-white"><Icon className="h-4 w-4 shrink-0 text-violet-600 dark:text-violet-300" />{label}</span>
              <span className={configTheme.muted}>{description}</span>
            </button>
          ))}
        </div>
      </section>
      {active === 'bale' && (
        <ChannelCard
          channel="bale"
          label="بازوی بله"
          accentClass="bg-gradient-to-r from-teal-500 to-teal-600"
          icon={
            <svg viewBox="0 0 24 24" className="w-6 h-6 fill-white">
              <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-1 14H9V8h2v8zm4 0h-2V8h2v8z" />
            </svg>
          }
        />
      )}
      {active === 'safir' && isSecurityAdmin && <BaleSafirPanel />}
      {active === 'miniapp' && isAdmin && <BaleMiniAppPanel />}
      {active === 'telegram' && (
        <ChannelCard
          channel="telegram"
          label="تلگرام"
          accentClass="bg-gradient-to-r from-blue-500 to-blue-600"
          icon={
            <svg viewBox="0 0 24 24" className="w-6 h-6 fill-white">
              <path d="M12 0C5.373 0 0 5.373 0 12s5.373 12 12 12 12-5.373 12-12S18.627 0 12 0zm5.562 8.248-2.014 9.5c-.148.673-.543.838-1.1.521l-3.05-2.247-1.47 1.415c-.163.163-.3.3-.615.3l.219-3.1 5.64-5.094c.245-.218-.053-.34-.38-.122L7.37 14.38l-3.016-.941c-.655-.205-.668-.655.137-.97l11.765-4.537c.547-.198 1.025.133.847.97l-.541-.654z" />
            </svg>
          }
        />
      )}
    </div>
  );
}
