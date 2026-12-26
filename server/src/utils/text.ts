/** Makes typed text safe inside a search pattern, so "+91" or "(" cannot break a search. */
export const escapeRegex = (value: unknown): string =>
  String(value ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Digits for a wa.me link. A 10-digit Indian mobile gets 91 in front. Empty if it isn't usable. */
export const whatsappNumber = (phone?: string): string => {
  let digits = String(phone ?? '').split(/[,/]/)[0].replace(/\D/g, '');
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
  if (digits.length === 10) digits = `91${digits}`;
  return digits.length >= 11 && digits.length <= 15 ? digits : '';
};

const PROTECTED = ['_id', '__v', 'id', 'user', 'createdAt', 'updatedAt', 'googleCalendarEventId'];
/** Removes fields a browser must never be able to overwrite. */
export const stripProtected = <T extends Record<string, any>>(body: T): T => {
  PROTECTED.forEach((f) => delete (body as any)[f]);
  return body;
};
