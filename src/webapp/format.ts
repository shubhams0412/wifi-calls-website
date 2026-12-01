/* Formatting helpers — mirror Core/Utils (PhoneFormatting, TimestampFormatting) in the iOS app. */

export const APP_NAME = 'Wi-Fi Calling & Texting';
export const SUPPORT_EMAIL = 'support@wifiphonecalls.com';
export const STORE_URL = 'https://apps.apple.com/app/id6781677176';

export const digits = (s: string | null | undefined) => String(s ?? '').replace(/\D/g, '');

/** US/CA national formatting: "+1 (212) 555-0143" / "(212) 555-0143". */
export function fmtPhone(raw: string | null | undefined): string {
  const d = digits(raw);
  if (!d) return '';
  if (d.length === 11 && d[0] === '1') return `+1 (${d.slice(1, 4)}) ${d.slice(4, 7)}-${d.slice(7)}`;
  if (d.length === 10) return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
  if (String(raw).trim()[0] === '+') return fmtIntl(d);
  return d;
}

// ITU calling codes: 1 and 7 are one digit, these are two digits, everything else is three.
const CC2 = new Set('20 27 30 31 32 33 34 36 39 40 41 43 44 45 46 47 48 49 51 52 53 54 55 56 57 58 60 61 62 63 64 65 66 81 82 84 86 90 91 92 93 94 95 98'.split(' '));
/** National-number grouping for common countries; others get readable groups ending in 4. */
const GROUPS: Record<string, number[]> = { '91': [5, 5], '44': [4, 6], '61': [3, 3, 3], '49': [3, 4, 4], '33': [1, 2, 2, 2, 2], '971': [2, 3, 4], '65': [4, 4], '86': [3, 4, 4] };

/** "+919586661481" → "+91 95866 61481", "+447700900123" → "+44 7700 900123". */
function fmtIntl(d: string): string {
  const cc = d[0] === '1' || d[0] === '7' ? d[0] : CC2.has(d.slice(0, 2)) ? d.slice(0, 2) : d.slice(0, 3);
  const n = d.slice(cc.length);
  if (n.length < 5) return '+' + d;
  const sizes = GROUPS[cc] && GROUPS[cc].reduce((a, b) => a + b, 0) === n.length ? GROUPS[cc] : chunks(n.length);
  const parts: string[] = [];
  let i = 0;
  for (const size of sizes) { parts.push(n.slice(i, i + size)); i += size; }
  return `+${cc} ${parts.join(' ')}`;
}
/** Group sizes for a number of the given length: 3s, ending in a group of 4 (10 → 3 3 4, 8 → 4 4). */
function chunks(len: number): number[] {
  if (len <= 6) return [len];
  const out = [4];
  let left = len - 4;
  while (left > 4) { out.unshift(3); left -= 3; }
  out.unshift(left);
  return out;
}

/** As-you-type formatting for a national number. */
export function fmtTyping(raw: string): string {
  const d = digits(raw);
  if (d.length <= 3) return d;
  if (d.length <= 6) return `(${d.slice(0, 3)}) ${d.slice(3)}`;
  if (d.length <= 10) return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
  return d;
}

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const pad = (n: number) => (n < 10 ? '0' : '') + n;

export const sameDay = (a: number | Date, b: number | Date) => {
  const x = new Date(a), y = new Date(b);
  return x.getFullYear() === y.getFullYear() && x.getMonth() === y.getMonth() && x.getDate() === y.getDate();
};
const yesterday = () => { const y = new Date(); y.setDate(y.getDate() - 1); return y; };

export function clock(t: number | Date): string {
  const d = new Date(t), h = d.getHours();
  return `${h % 12 || 12}:${pad(d.getMinutes())} ${h < 12 ? 'AM' : 'PM'}`;
}

/** Inbox / call-history timestamp. */
export function when(t: number): string {
  const d = new Date(t), now = new Date();
  if (sameDay(d, now)) return clock(d);
  if (sameDay(d, yesterday())) return 'Yesterday';
  if (d.getFullYear() === now.getFullYear()) return `${MON[d.getMonth()]} ${d.getDate()}, ${clock(d)}`;
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}, ${clock(d)}`;
}

/** Day separator pill in threads. */
export function dayLabel(t: number): string {
  const d = new Date(t), now = new Date();
  if (sameDay(d, now)) return 'Today';
  if (sameDay(d, yesterday())) return 'Yesterday';
  if (d.getFullYear() === now.getFullYear()) return `${DAY[d.getDay()]}, ${d.getDate()} ${MON[d.getMonth()]}`;
  return `${d.getDate()} ${MON[d.getMonth()]} ${d.getFullYear()}`;
}

export const longDate = (t: number | Date) => { const d = new Date(t); return `${MON[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`; };

export function purchaseDate(t: number): string {
  const d = new Date(t), now = new Date();
  if (sameDay(d, now)) return 'Today · ' + clock(d);
  if (sameDay(d, yesterday())) return 'Yesterday · ' + clock(d);
  if (d.getFullYear() === now.getFullYear()) return `${MON[d.getMonth()]} ${d.getDate()} · ${clock(d)}`;
  return `${longDate(t)} · ${clock(d)}`;
}

/** "45s", "2m 5s", "1h 3m". */
export function dur(s: number): string {
  s = Math.round(s || 0);
  if (s < 60) return s + 's';
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

export const mmss = (s: number) => { s = Math.max(0, Math.round(s || 0)); return `${pad(Math.floor(s / 60))}:${pad(s % 60)}`; };

/** First letter of a name for avatars ("" when there is none — avatar then shows a person glyph). */
export const initial = (name: string | null | undefined) => {
  const m = String(name ?? '').match(/[A-Za-zÀ-ɏ]/);
  return m ? m[0].toUpperCase() : '';
};

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');
