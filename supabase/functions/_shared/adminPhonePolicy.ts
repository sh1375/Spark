// Privileged repair is not general administrator access. Unknown or absent
// role flags are denied for security-sensitive changes.
export type PhoneRole = {is_security_admin?: unknown; is_admin?: unknown; is_active?: unknown; account_status?: unknown};
export function activePhoneSecurityAdmin(p: PhoneRole | null | undefined): boolean {
  return p?.is_security_admin === true && p.is_active === true && p.account_status === "ACTIVE";
}
export function ordinaryActivePhoneTarget(p: PhoneRole | null | undefined): boolean {
  return p?.is_admin === false && p.is_security_admin === false && p.is_active === true && p.account_status === "ACTIVE";
}
export function canAdminMutatePhone(actor: string, target: string, caller: PhoneRole | null | undefined, profile: PhoneRole | null | undefined): boolean {
  return !!actor && !!target && actor !== target && activePhoneSecurityAdmin(caller) && ordinaryActivePhoneTarget(profile);
}
