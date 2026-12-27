import type { LoginMethod } from './nativePasswordCode';

/** Infer only from submitted text. Never probe account existence or retry another method. */
export function inferNativeLoginIdentifier(value: string): { method: LoginMethod; identifier: string } {
  const identifier = value.trim();
  if (identifier.includes('@')) return { method: 'email', identifier };
  const phone = identifier.replace(/[۰-۹٠-٩]/g, digit => String(digit.charCodeAt(0) % 16)).replace(/[\s\-()]/g, '');
  if (/^(?:\+98|0098|98|0)?9\d{9}$/.test(phone)) {
    return { method: 'phone', identifier: '98' + phone.slice(-10) };
  }
  return { method: 'username', identifier };
}
