// Pix copia-e-cola (BR Code EMV padrão Bacen).
function emvField(id, val) {
  const s = String(val);
  return id + String(s.length).padStart(2, '0') + s;
}

function isValidCpf(digits) {
  if (!/^\d{11}$/.test(digits)) return false;
  if (/^(\d)\1{10}$/.test(digits)) return false;
  let sum = 0;
  for (let i = 0; i < 9; i++) sum += Number(digits[i]) * (10 - i);
  let d1 = (sum * 10) % 11;
  if (d1 === 10) d1 = 0;
  if (d1 !== Number(digits[9])) return false;
  sum = 0;
  for (let i = 0; i < 10; i++) sum += Number(digits[i]) * (11 - i);
  let d2 = (sum * 10) % 11;
  if (d2 === 10) d2 = 0;
  return d2 === Number(digits[10]);
}

export function cleanPixKey(key) {
  let k = String(key || '').trim().replace(/^'+/, '').trim();
  if (!k) return '';
  if (k.includes('@')) return k.toLowerCase();
  if (/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(k)) {
    return k.toLowerCase();
  }
  const digits = k.replace(/\D/g, '');
  if (k.startsWith('+') && digits.length >= 10 && digits.length <= 15) {
    return '+' + digits;
  }
  if (/^\d{3}\.\d{3}\.\d{3}-\d{2}$/.test(k)) {
    return digits; // CPF formatado
  }
  if (/^\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}$/.test(k) || digits.length === 14) {
    return digits; // CNPJ
  }
  if ((digits.length === 12 || digits.length === 13) && digits.startsWith('55')) {
    return '+' + digits; // Telefone BR já com DDI 55
  }
  if (digits.length === 11) {
    const looksLikePhone = /[()\s]/.test(k);
    if (!looksLikePhone && isValidCpf(digits)) {
      return digits; // CPF válido (11 dígitos)
    }
    const ddd = parseInt(digits.slice(0, 2), 10);
    if (ddd >= 11 && ddd <= 99 && digits.charAt(2) === '9') {
      return '+55' + digits; // Celular BR com DDD (inclui DDD 55)
    }
    return digits; // Fallback CPF (11 dígitos)
  }
  if (digits.length === 10) {
    const ddd = parseInt(digits.slice(0, 2), 10);
    if (ddd >= 11 && ddd <= 99) return '+55' + digits; // Telefone fixo BR com DDD
  }
  return digits || k;
}

function sanitizeEmvText(raw, fallback, maxLen) {
  const cleaned = String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9 .\-&]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase()
    .slice(0, maxLen)
    .trim();
  return cleaned || fallback;
}

export function buildPixBrCode(key, holder, city, amount, txid) {
  const cleanKey = cleanPixKey(key);
  if (!cleanKey) return '';
  const n = sanitizeEmvText(holder, 'STUDIO NAILS', 25);
  const c = sanitizeEmvText(city, 'SAO PAULO', 15);
  const cleanTxid = String(txid || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9]/g, '')
    .slice(0, 25);
  const tid = cleanTxid || '***';
  const gui = emvField('00', 'br.gov.bcb.pix') + emvField('01', cleanKey);
  let p = emvField('00', '01') + emvField('26', gui) + emvField('52', '0000') + emvField('53', '986');
  const numAmount = Number(amount);
  if (Number.isFinite(numAmount) && numAmount > 0) p += emvField('54', numAmount.toFixed(2));
  p += emvField('58', 'BR') + emvField('59', n) + emvField('60', c) + emvField('62', emvField('05', tid)) + '6304';
  let crc = 0xFFFF;
  for (let i = 0; i < p.length; i++) {
    crc ^= (p.charCodeAt(i) << 8);
    for (let b = 0; b < 8; b++) crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) & 0xFFFF : (crc << 1) & 0xFFFF;
  }
  return p + crc.toString(16).toUpperCase().padStart(4, '0');
}
