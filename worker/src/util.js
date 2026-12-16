// Utilitários compartilhados do Worker.

// Telefone BR local: só dígitos, sem zeros à esquerda e sem o 55 do país (10 ou 11 dígitos).
export function normalizeBrPhone(s) {
  let d = String(s || '').replace(/\D/g, '').replace(/^0+/, '');
  if (!d) return '';
  if (d.startsWith('550') && (d.length === 13 || d.length === 14)) d = d.slice(3);
  else if (d.startsWith('55') && (d.length === 12 || d.length === 13)) d = d.slice(2);
  return d;
}

export function toMin(t) {
  const [h, m] = String(t || '09:00').split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

export function fromMin(m) {
  const total = Math.max(0, Math.round(Number(m) || 0));
  return String(Math.floor(total / 60)).padStart(2, '0') + ':' + String(total % 60).padStart(2, '0');
}

export async function sha256Hex(s) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(s)));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Hash de PIN no mesmo formato do app original (App_Manicure.html@e701efd): os PINs já salvos
// nas planilhas e o padrão legado 123456 continuam batendo.
export function hashPin(pin) {
  return sha256Hex('NAIL_STUDIO_PRO_SALT_2026_' + String(pin ?? '').trim().toLowerCase());
}

// Ex.: newId('AG') -> 'AG-483920'
export function newId(prefix) {
  const n = 100000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 900000);
  return `${prefix}-${n}`;
}

// Data (YYYY-MM-DD) e minutos desde 00:00 em America/Sao_Paulo; `now` é um Date (injetável).
export function saoPauloNow(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo', hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).formatToParts(now);
  const p = Object.fromEntries(parts.map((x) => [x.type, x.value]));
  return { isoDate: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute) };
}

// Evita que texto vindo de clientes seja interpretado como fórmula (USER_ENTERED).
export function sanitizeCell(value) {
  if (typeof value !== 'string') return value;
  return /^[=+\-@\t\r]/.test(value) ? "'" + value : value;
}

export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export function isValidDate(s) {
  const str = String(s || '').trim();
  if (!DATE_RE.test(str)) return false;
  const [y, m, d] = str.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function isValidTime(s) {
  return TIME_RE.test(String(s || '').trim());
}

export function dayOfWeekIso(dateStr) {
  const [y, m, d] = String(dateStr).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export function addDaysIso(dateStr, days) {
  const [y, m, d] = String(dateStr).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return [
    String(dt.getUTCFullYear()).padStart(4, '0'),
    String(dt.getUTCMonth() + 1).padStart(2, '0'),
    String(dt.getUTCDate()).padStart(2, '0'),
  ].join('-');
}

// Permite vazio, https://, caminho interno /api/photos/... ou data:image/{jpeg,png,webp};base64,...
export function isSafeImageUrl(url) {
  const u = String(url || '').trim();
  if (!u) return true;
  if (/^https:\/\/[^\s<>"']+$/i.test(u)) return true;
  if (/^\/api\/photos\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9_-]+\.(?:jpg|jpeg|png|webp)$/.test(u)) return true;
  if (/^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(u)) return true;
  return false;
}
