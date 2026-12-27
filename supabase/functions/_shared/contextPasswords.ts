// Organization-specific words forbidden as password bases. Keep this exact
// list synchronized with the GoTrue build generator; no actual credentials.
export const contextPasswords = ["spark","shahrmeeting","shahrbank","bankshahr","shahr","shahrmeetingir","sparkadmin","shahrmeetingadmin","shahrbankadmin","bankshahradmin","securityadmin","administrator","بانکشهر","شهرمیتینگ","اسپارک","مدیرامنیت","مدیرسامانه"] as const;
export function isContextPassword(value: string): boolean {
  const folded = value.toLowerCase().replace(/ي/gu, "ی").replace(/ك/gu, "ک").replace(/[\s\u0085\u200c\u200d._@!#-]/gu, "").replace(/^[0-9۰-۹٠-٩]+|[0-9۰-۹٠-٩]+$/gu, "");
  return (contextPasswords as readonly string[]).includes(folded);
}
