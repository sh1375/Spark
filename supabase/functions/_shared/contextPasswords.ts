// Organization-specific words forbidden as password bases. Keep this exact
// list synchronized with the GoTrue build generator; no actual credentials.
export const contextPasswords = ["spark","shahrmeeting","shahrbank","bankshahr","shahr","shahrmeetingir","بانکشهر","شهرمیتینگ","اسپارک"] as const;
export function isContextPassword(value: string): boolean {
  const folded = value.toLowerCase().replace(/[\s._@!#-]/gu, "").replace(/^[0-9۰-۹٠-٩]+|[0-9۰-۹٠-٩]+$/gu, "");
  return (contextPasswords as readonly string[]).includes(folded);
}
