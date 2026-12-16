// Motor de horários flexíveis: grade por dia da semana (HORARIOS_SEMANA),
// exceções por data (aba Horarios_Especiais) e cálculo de vagas/dias abertos.
import { UserError } from './errors.js';
import {
  toMin, fromMin, isValidDate, isValidTime, dayOfWeekIso, addDaysIso, sanitizeCell,
} from './util.js';

export const SPECIAL_DAYS_TAB = 'Horarios_Especiais';
export const SPECIAL_DAYS_HEAD = ['Data', 'Tipo', 'Inicio', 'Fim', 'PausaInicio', 'PausaFim', 'Horarios', 'Motivo'];
const DAY_KEYS = ['0', '1', '2', '3', '4', '5', '6'];

function cleanFixedHours(raw) {
  if (raw === undefined || raw === null || raw === '') return [];
  let arr = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[')) {
      try { arr = JSON.parse(trimmed); } catch { arr = trimmed.split(','); }
    } else {
      arr = trimmed.split(',');
    }
  }
  if (!Array.isArray(arr)) throw new UserError('Lista de horários fixos inválida.');
  const seen = new Set();
  const out = [];
  for (const item of arr) {
    const h = String(item || '').trim();
    if (!h) continue;
    if (!isValidTime(h)) throw new UserError(`Horário inválido: ${h}. Use HH:MM.`);
    if (!seen.has(h)) {
      seen.add(h);
      out.push(h);
    }
  }
  return out.sort((a, b) => toMin(a) - toMin(b));
}

function validateDayRange({ ativo, inicio, fim, pausaInicio, pausaFim, horarios }, label) {
  const fixed = cleanFixedHours(horarios);
  const ini = String(inicio || '').trim();
  const f = String(fim || '').trim();
  const pIni = String(pausaInicio || '').trim();
  const pFim = String(pausaFim || '').trim();

  if (ini && !isValidTime(ini)) throw new UserError(`Horário de início inválido em ${label}. Use HH:MM.`);
  if (f && !isValidTime(f)) throw new UserError(`Horário de fim inválido em ${label}. Use HH:MM.`);
  if (pIni && !isValidTime(pIni)) throw new UserError(`Início de pausa inválido em ${label}. Use HH:MM.`);
  if (pFim && !isValidTime(pFim)) throw new UserError(`Fim de pausa inválido em ${label}. Use HH:MM.`);

  if ((pIni && !pFim) || (!pIni && pFim)) {
    throw new UserError(`Informe início e fim da pausa em ${label}.`);
  }
  if (pIni && pFim && toMin(pIni) >= toMin(pFim)) {
    throw new UserError(`A pausa em ${label} precisa terminar depois de começar.`);
  }

  if (ativo && fixed.length === 0) {
    if (!ini || !f) throw new UserError(`Informe horário de início e fim em ${label}.`);
    if (toMin(ini) >= toMin(f)) throw new UserError(`O fechamento em ${label} deve ser depois da abertura.`);
    if (pIni && pFim && (toMin(pIni) < toMin(ini) || toMin(pFim) > toMin(f))) {
      throw new UserError(`A pausa em ${label} deve ficar dentro do expediente.`);
    }
  } else if (ini && f && toMin(ini) >= toMin(f)) {
    throw new UserError(`O fechamento em ${label} deve ser depois da abertura.`);
  }

  return {
    ativo: Boolean(ativo),
    inicio: ini || '09:00',
    fim: f || '19:00',
    pausaInicio: pIni,
    pausaFim: pFim,
    horarios: fixed,
  };
}

// Constrói uma grade 0..6 retrocompatível a partir dos campos legados do studio.
export function buildFallbackWeeklySchedule(studio) {
  const allowed = new Set(
    String(studio.diasAtendimento || '1,2,3,4,5,6')
      .split(',')
      .map((x) => x.trim())
      .filter((x) => x !== '')
      .map(Number)
  );
  const inicio = isValidTime(studio.horarioInicio) ? studio.horarioInicio : '09:00';
  const fim = isValidTime(studio.horarioFim) ? studio.horarioFim : '19:00';
  const pausaInicio = isValidTime(studio.almocoInicio) ? studio.almocoInicio : '';
  const pausaFim = isValidTime(studio.almocoFim) ? studio.almocoFim : '';
  const out = {};
  for (const k of DAY_KEYS) {
    out[k] = {
      ativo: allowed.has(Number(k)),
      inicio,
      fim,
      pausaInicio: pausaInicio && pausaFim && toMin(pausaFim) > toMin(pausaInicio) ? pausaInicio : '',
      pausaFim: pausaInicio && pausaFim && toMin(pausaFim) > toMin(pausaInicio) ? pausaFim : '',
      horarios: [],
    };
  }
  return out;
}

// Lê HORARIOS_SEMANA de cfgMap com fallback seguro para estúdios legados.
export function parseWeeklySchedule(rawJson, legacyStudio) {
  const fallback = buildFallbackWeeklySchedule(legacyStudio);
  if (!rawJson || typeof rawJson !== 'string') return fallback;
  let parsed;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return fallback;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return fallback;
  const out = {};
  for (const k of DAY_KEYS) {
    const d = parsed[k];
    if (!d || typeof d !== 'object') {
      out[k] = fallback[k];
      continue;
    }
    try {
      out[k] = validateDayRange({
        ativo: Boolean(d.ativo),
        inicio: d.inicio ?? fallback[k].inicio,
        fim: d.fim ?? fallback[k].fim,
        pausaInicio: d.pausaInicio ?? '',
        pausaFim: d.pausaFim ?? '',
        horarios: d.horarios ?? [],
      }, `dia ${k}`);
    } catch {
      out[k] = fallback[k];
    }
  }
  return out;
}

const DAY_NAMES = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];

export function validateWeeklySchedule(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new UserError('Informe a grade semanal de horários.');
  }
  for (const k of Object.keys(input)) {
    if (!DAY_KEYS.includes(String(k))) {
      throw new UserError(`Dia da semana inválido: ${k}. Use 0 (Dom) a 6 (Sáb).`);
    }
  }
  const out = {};
  for (const k of DAY_KEYS) {
    const raw = input[k];
    if (!raw || typeof raw !== 'object') {
      out[k] = { ativo: false, inicio: '09:00', fim: '19:00', pausaInicio: '', pausaFim: '', horarios: [] };
    } else {
      out[k] = validateDayRange(raw, DAY_NAMES[Number(k)]);
    }
  }
  return out;
}

export function validateSpecialDay(p) {
  if (!p || typeof p !== 'object') throw new UserError('Dados da data especial inválidos.');
  const data = String(p.data || '').trim();
  if (!isValidDate(data)) throw new UserError('Data inválida. Use o formato AAAA-MM-DD.');
  const tipo = String(p.tipo || '').trim().toUpperCase();
  if (tipo !== 'FECHADO' && tipo !== 'ESPECIAL') {
    throw new UserError('Tipo inválido. Use FECHADO ou ESPECIAL.');
  }
  const motivo = String(p.motivo || '').trim().slice(0, 120);
  if (tipo === 'FECHADO') {
    return { data, tipo, inicio: '', fim: '', pausaInicio: '', pausaFim: '', horarios: [], motivo };
  }
  const day = validateDayRange({
    ativo: true,
    inicio: p.inicio,
    fim: p.fim,
    pausaInicio: p.pausaInicio,
    pausaFim: p.pausaFim,
    horarios: p.horarios,
  }, `data ${data}`);
  return {
    data,
    tipo,
    inicio: day.horarios.length ? (p.inicio ? day.inicio : '') : day.inicio,
    fim: day.horarios.length ? (p.fim ? day.fim : '') : day.fim,
    pausaInicio: day.pausaInicio,
    pausaFim: day.pausaFim,
    horarios: day.horarios,
    motivo,
  };
}

export async function readSpecialDays(g, sid) {
  const rows = await g.readTab(sid, SPECIAL_DAYS_TAB);
  const out = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    if (!r || !r[0] || !isValidDate(r[0])) continue;
    const tipo = String(r[1] || '').trim().toUpperCase();
    if (tipo !== 'FECHADO' && tipo !== 'ESPECIAL') continue;
    let horarios = [];
    try { horarios = cleanFixedHours(r[6] || ''); } catch { horarios = []; }
    out.push({
      data: String(r[0]).trim(),
      tipo,
      inicio: String(r[2] || '').trim(),
      fim: String(r[3] || '').trim(),
      pausaInicio: String(r[4] || '').trim(),
      pausaFim: String(r[5] || '').trim(),
      horarios,
      motivo: String(r[7] || '').trim(),
    });
  }
  return out.sort((a, b) => a.data.localeCompare(b.data));
}

export async function writeSpecialDays(g, sid, list) {
  await g.ensureTab(sid, SPECIAL_DAYS_TAB, SPECIAL_DAYS_HEAD);
  const sorted = [...list].sort((a, b) => a.data.localeCompare(b.data));
  const rows = [
    SPECIAL_DAYS_HEAD,
    ...sorted.map((d) => [
      d.data,
      d.tipo,
      d.inicio || '',
      d.fim || '',
      d.pausaInicio || '',
      d.pausaFim || '',
      (d.horarios || []).join(','),
      sanitizeCell(d.motivo || ''),
    ]),
  ];
  await g.writeTab(sid, SPECIAL_DAYS_TAB, rows);
}

// Resolve qual regra vigora na data (exceção em Horarios_Especiais tem precedência sobre HORARIOS_SEMANA).
export function resolveDayRule(studio, specialDays, dateStr) {
  const special = (specialDays || []).find((d) => d.data === dateStr);
  if (special) {
    if (special.tipo === 'FECHADO') {
      return {
        origem: 'ESPECIAL_FECHADO',
        ativo: false,
        inicio: '',
        fim: '',
        pausaInicio: '',
        pausaFim: '',
        horarios: [],
        motivo: special.motivo || '',
      };
    }
    return {
      origem: 'ESPECIAL',
      ativo: true,
      inicio: special.inicio || studio.horarioInicio || '09:00',
      fim: special.fim || studio.horarioFim || '19:00',
      pausaInicio: special.pausaInicio || '',
      pausaFim: special.pausaFim || '',
      horarios: special.horarios || [],
      motivo: special.motivo || '',
    };
  }

  const dow = String(dayOfWeekIso(dateStr));
  const week = studio.horariosSemana || buildFallbackWeeklySchedule(studio);
  const day = week[dow] || { ativo: false, inicio: '09:00', fim: '19:00', pausaInicio: '', pausaFim: '', horarios: [] };
  return {
    origem: day.ativo ? 'SEMANAL' : 'SEMANAL_FECHADO',
    ativo: Boolean(day.ativo),
    inicio: day.inicio || '09:00',
    fim: day.fim || '19:00',
    pausaInicio: day.pausaInicio || '',
    pausaFim: day.pausaFim || '',
    horarios: day.horarios || [],
    motivo: '',
  };
}

export function clampStep(intervaloMinutos) {
  const n = Number(intervaloMinutos);
  if (!Number.isFinite(n) || n <= 0) return 60;
  return Math.max(5, Math.min(240, Math.round(n)));
}

export function computeSlotsForDay({
  studio, rule, agRows, calendarEvents = [], dateStr, duracaoMin = 0, nowInfo,
}) {
  if (!rule || !rule.ativo) return [];
  const step = clampStep(studio.intervaloMinutos);
  const duracao = Number(duracaoMin) > 0 ? Math.round(Number(duracaoMin)) : step;
  const hasFixed = Array.isArray(rule.horarios) && rule.horarios.length > 0;

  const busy = [];
  for (let i = 1; i < (agRows || []).length; i++) {
    const r = agRows[i];
    const st = String((r && r[11]) || '').toUpperCase();
    if (r && r[1] === dateStr && st !== 'CANCELADO') {
      const s = toMin(r[2]);
      const e = toMin(r[3]);
      if (e > s) busy.push({ s, e, origem: st === 'BLOQUEADO' ? 'BLOQUEIO' : 'RESERVA' });
    }
  }
  for (const ev of calendarEvents || []) {
    if (ev && Number.isFinite(ev.startMin) && Number.isFinite(ev.endMin) && ev.endMin > ev.startMin) {
      busy.push({ s: ev.startMin, e: ev.endMin, origem: 'GOOGLE' });
    }
  }
  // Pausa/almoço só se aplica à geração por faixa (modo horários fixos define explicitamente cada horário).
  if (!hasFixed && rule.pausaInicio && rule.pausaFim) {
    const ps = toMin(rule.pausaInicio);
    const pe = toMin(rule.pausaFim);
    if (pe > ps) busy.push({ s: ps, e: pe, origem: 'PAUSA' });
  }

  const nowMinutes = nowInfo.minutes + 15;
  const slots = [];
  const pushSlot = (t, endT) => {
    const isPast = dateStr < nowInfo.isoDate || (dateStr === nowInfo.isoDate && t < nowMinutes);
    const hit = isPast ? null : busy.find((b) => t < b.e && endT > b.s);
    const slot = {
      horaInicio: fromMin(t),
      horaFim: fromMin(endT),
      disponivel: !isPast && !hit,
      motivo: isPast ? 'PASSOU' : (hit ? 'OCUPADO' : 'LIVRE'),
    };
    if (hit) slot.origem = hit.origem;
    slots.push(slot);
  };

  if (hasFixed) {
    for (const h of rule.horarios) {
      if (!isValidTime(h)) continue;
      const t = toMin(h);
      const endT = t + duracao;
      if (endT > 1440) continue;
      pushSlot(t, endT);
    }
    return slots;
  }

  const startM = toMin(rule.inicio);
  const endM = toMin(rule.fim);
  if (endM <= startM) return [];
  for (let t = startM; t + duracao <= endM; t += step) {
    pushSlot(t, t + duracao);
  }
  return slots;
}

export function computeOpenDates({ studio, specialDays, agRows, catalogo, nowInfo, windowDays = 30 }) {
  const activeDurs = (catalogo || [])
    .filter((s) => s && s.ativo !== false && Number(s.duracaoMin) > 0)
    .map((s) => Number(s.duracaoMin));
  const minDur = activeDurs.length ? Math.min(...activeDurs) : clampStep(studio.intervaloMinutos);

  const open = [];
  for (let offset = 0; offset < windowDays; offset++) {
    const dateStr = addDaysIso(nowInfo.isoDate, offset);
    const rule = resolveDayRule(studio, specialDays, dateStr);
    if (!rule.ativo) continue;
    const slots = computeSlotsForDay({
      studio, rule, agRows, calendarEvents: [], dateStr, duracaoMin: minDur, nowInfo,
    });
    if (slots.some((s) => s.disponivel)) open.push(dateStr);
  }
  return open;
}
