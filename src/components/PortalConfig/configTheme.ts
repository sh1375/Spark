// Shared presentation primitives for PortalConfig. Primary uses the runtime
// appearance.primary_color via the violet accent scale in tailwind.config.js.
// Prefer SectionCard plus these tokens over introducing standalone palettes.
export const configTheme = {
  card: 'min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-[0_7px_22px_rgba(15,23,42,0.035)] dark:border-slate-800 dark:bg-slate-900',
  header: 'flex min-w-0 flex-wrap items-center gap-2 border-b border-slate-100 px-3.5 py-2.5 dark:border-slate-800',
  title: 'min-w-0 break-words text-xs font-bold text-slate-800 dark:text-white',
  body: 'min-w-0 space-y-4 p-3.5 sm:p-5',
  grid: 'grid min-w-0 grid-cols-1 gap-3 p-3.5 md:grid-cols-2',
  panel: 'min-w-0 rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-slate-700 dark:bg-slate-800/50',
  label: 'block min-w-0 break-words text-xs font-bold text-slate-700 dark:text-slate-200',
  muted: 'min-w-0 break-words text-xs leading-6 text-slate-500 dark:text-slate-400',
  field: 'mt-1.5 min-h-11 w-full min-w-0 max-w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800 outline-none transition focus:border-violet-300 focus:ring-2 focus:ring-violet-500/20 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-white dark:placeholder-slate-500 sm:min-h-9',
  primary: 'inline-flex min-h-11 w-full min-w-0 items-center justify-center gap-2 rounded-lg bg-violet-600 px-4 py-2 text-center text-xs font-bold text-white transition hover:bg-violet-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-violet-600 dark:hover:bg-violet-500 dark:focus-visible:ring-offset-slate-900 sm:min-h-9 sm:w-auto',
  secondary: 'inline-flex min-h-11 w-full min-w-0 items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white px-4 py-2 text-center text-xs font-bold text-slate-700 transition hover:bg-slate-50 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800 dark:focus-visible:ring-offset-slate-900 sm:min-h-9 sm:w-auto',
  danger: 'inline-flex min-h-11 w-full min-w-0 items-center justify-center gap-2 rounded-lg bg-rose-700 px-4 py-2 text-center text-xs font-bold text-white transition hover:bg-rose-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-rose-700 dark:hover:bg-rose-600 dark:focus-visible:ring-offset-slate-900 sm:min-h-9 sm:w-auto',
} as const;
