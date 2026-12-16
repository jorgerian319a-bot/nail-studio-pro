// Google Agenda no servidor (porta de syncGoogleCalendarCloudDirect e das ações gcal do painel).
// Credenciais ficam na aba Configuracoes do studio: GCAL_REFRESH_TOKEN (OAuth) ou GCAL_WEBHOOK_URL.
// Assinatura: syncCalendar(ctx, action, booking?, eventId?) — o studio vem de ctx.session.sid (painel)
// ou ctx.sid (página da cliente).
import { UserError } from './errors.js';
import { loadStudio } from './studio.js';
import { saoPauloNow, fromMin, addDaysIso } from './util.js';
import { signToken } from './session.js';

const CALSTART_TTL = 60;

const TZ = 'America/Sao_Paulo';
const HOOK_PREFIX = 'https://script.google.com/';
const sidOf = (ctx) => (ctx.session && ctx.session.sid) || ctx.sid;
const isHook = (u) => String(u || '').startsWith(HOOK_PREFIX);

// Placeholders (GCAL-...) e ids já apagados (DELETED_...) não existem na Agenda.
export function isRealEventId(id) {
  const s = String(id || '');
  return !!s && !s.startsWith('GCAL-') && !s.startsWith('DELETED_');
}

function normalizeCalendarConfig(cfgMap = {}) {
  const v = (k) => String(cfgMap[k] || '').trim();
  const refreshToken = v('GCAL_REFRESH_TOKEN') || String(cfgMap.refreshToken || '').trim();
  const webhookUrl = v('GCAL_WEBHOOK_URL') || String(cfgMap.webhookUrl || '').trim();
  const connectedEmail = v('GCAL_CONNECTED_EMAIL') || v('ADMIN_LOGIN_ID') || String(cfgMap.connectedEmail || '').trim();
  const syncFlag = v('SINCRONIZAR_AGENDA') || String(cfgMap.sincronizarAgenda || '').trim();
  const syncEnabled = !/^(NAO|NÃO|FALSE|0)$/i.test(syncFlag);
  return { refreshToken, webhookUrl, connectedEmail, syncEnabled };
}

async function readConfig(ctx, sid) {
  const { cfgMap } = await loadStudio(ctx.g, sid, ctx.origin);
  return normalizeCalendarConfig(cfgMap);
}

// Grava chaves em Configuracoes (ler-alterar-gravar), preservando as demais linhas.
export async function upsertConfig(ctx, sid, updates) {
  const rows = await ctx.g.readTab(sid, 'Configuracoes');
  const out = rows.length ? rows.map((r) => [...r]) : [['Chave', 'Valor', 'Descricao']];
  for (const [k, val] of Object.entries(updates)) {
    const row = out.slice(1).find((r) => r && String(r[0]).trim() === k);
    if (row) row[1] = val;
    else out.push([k, val, 'Configuração Cloud Direct']);
  }
  await ctx.g.writeTab(sid, 'Configuracoes', out);
}

function buildEvent(b) {
  const date = String(b.data || '').includes('/') ? b.data.split('/').reverse().join('-') : b.data;
  const at = (t) => (t === '24:00' ? `${addDaysIso(date, 1)}T00:00:00` : `${date}T${t}:00`);
  const nome = b.servicoNome || 'Procedimento';
  const cli = b.clienteNome || 'Cliente';
  return {
    summary: `💅 ${nome} - ${cli}`,
    description: [
      'Reserva confirmada via Nail Studio Pro',
      'Cliente: ' + (b.clienteNome || ''),
      'WhatsApp: ' + (b.clienteWhatsApp || ''),
      'Procedimento: ' + (b.servicoNome || ''),
      'Valor: R$ ' + Number(b.valor || 0).toFixed(2),
      'Código: ' + (b.id || ''),
    ].join('\n'),
    start: { dateTime: at(b.horaInicio || '09:00'), timeZone: TZ },
    end: { dateTime: at(b.horaFim || '10:00'), timeZone: TZ },
  };
}

function isRevokedTokenError(e) {
  if (!e) return false;
  if (e.status === 401) return true;
  if (e.status === 400 && /invalid_grant/i.test(String(e.message || ''))) return true;
  return false;
}

// CREATE -> { eventId }; UPDATE -> { eventId }; DELETE -> {}; qualquer falha ou studio sem agenda -> null. Nunca lança.
export async function syncCalendar(ctx, action, booking = null, eventId = null) {
  try {
    const cfg = await readConfig(ctx, sidOf(ctx));
    if (!cfg.syncEnabled) return null;
    const wantsDelete = action === 'DELETE' && isRealEventId(eventId);
    const wantsUpdate = action === 'UPDATE' && !!booking && isRealEventId(eventId);
    if (action === 'CREATE' && !booking) return null;
    if (action === 'DELETE' && !wantsDelete) return null;
    if (action === 'UPDATE' && !wantsUpdate) return null;
    if (!['CREATE', 'UPDATE', 'DELETE'].includes(action)) return null;

    if (cfg.refreshToken) {
      try {
        const token = await ctx.g.calendarAccessToken(cfg.refreshToken);
        if (action === 'CREATE') return { eventId: await ctx.g.createCalendarEvent(token, buildEvent(booking)) };
        if (action === 'UPDATE') {
          const updated = await ctx.g.updateCalendarEvent(token, eventId, buildEvent(booking));
          return updated ? { eventId } : null;
        }
        await ctx.g.deleteCalendarEvent(token, eventId);
        return {};
      } catch (e) {
        console.warn('Agenda (OAuth) falhou:', e && e.name, e && e.status);
        // como no app original, tenta o webhook se houver
      }
    }
    if (isHook(cfg.webhookUrl)) {
      const data = await ctx.g.postWebhook(cfg.webhookUrl, { action, eventData: booking, eventId });
      if (data && data.success) {
        if (action === 'CREATE') return data.eventId ? { eventId: String(data.eventId) } : null;
        if (action === 'UPDATE') return { eventId };
        return {};
      }
    }
  } catch (e) {
    console.warn('Agenda falhou:', e && e.name, e && e.status);
  }
  return null;
}

// Converte um evento da API Google Calendar para intervalo [startMin, endMin] no dia `dateStr` (America/Sao_Paulo).
function mapCalendarEventForDate(ev, dateStr) {
  if (!ev || !ev.start || !ev.end) return null;
  if (ev.start.date && !ev.start.dateTime) {
    const startDate = String(ev.start.date);
    const endDate = String(ev.end.date || startDate);
    if (startDate <= dateStr && dateStr < endDate) {
      return {
        id: String(ev.id || ''),
        summary: String(ev.summary || 'Compromisso'),
        horaInicio: '00:00',
        horaFim: '24:00',
        startMin: 0,
        endMin: 1440,
        allDay: true,
      };
    }
    return null;
  }
  if (!ev.start.dateTime || !ev.end.dateTime) return null;
  const sDt = new Date(ev.start.dateTime);
  const eDt = new Date(ev.end.dateTime);
  if (Number.isNaN(sDt.getTime()) || Number.isNaN(eDt.getTime())) return null;
  const sSp = saoPauloNow(sDt);
  const eSp = saoPauloNow(eDt);
  if (sSp.isoDate > dateStr || eSp.isoDate < dateStr) return null;
  const startMin = sSp.isoDate < dateStr ? 0 : sSp.minutes;
  const endMin = eSp.isoDate > dateStr ? 1440 : eSp.minutes;
  if (endMin <= startMin) return null;
  return {
    id: String(ev.id || ''),
    summary: String(ev.summary || 'Compromisso'),
    horaInicio: fromMin(startMin),
    horaFim: endMin >= 1440 ? '24:00' : fromMin(endMin),
    startMin,
    endMin,
    allDay: false,
  };
}

// Leitura bidirecional (best-effort) dos eventos ocupados do dia na Google Agenda.
// Aceita (env, google, config, dateStr) ou (ctx, dateStr). Nunca lança: retorna [] em caso de falha.
export async function listCalendarEvents(arg1, arg2, arg3, arg4) {
  try {
    let google, cfg, dateStr;
    if (arguments.length === 2 && arg1 && arg1.g) {
      google = arg1.g;
      cfg = await readConfig(arg1, sidOf(arg1));
      dateStr = arg2;
    } else {
      google = arg2;
      cfg = normalizeCalendarConfig(arg3 || {});
      dateStr = arg4;
    }
    if (!google || typeof google.listCalendarEvents !== 'function') return [];
    if (!cfg.syncEnabled || !cfg.refreshToken || !dateStr) return [];
    const token = await google.calendarAccessToken(cfg.refreshToken);
    const timeMin = `${dateStr}T00:00:00-03:00`;
    const timeMax = `${addDaysIso(dateStr, 1)}T00:00:00-03:00`;
    const items = await google.listCalendarEvents(token, timeMin, timeMax);
    const out = [];
    for (const ev of items || []) {
      const mapped = mapCalendarEventForDate(ev, dateStr);
      if (mapped) out.push(mapped);
    }
    return out;
  } catch (e) {
    console.warn('Agenda (listar eventos) falhou:', e && e.name, e && e.status);
    return [];
  }
}

export const calendarHandlers = {
  // Token curto só para abrir /api/oauth/start?intent=calendar&t=... (o de sessão nunca vai na URL).
  async adminGetCalendarConnectToken(ctx) {
    const token = await signToken({ kind: 'calstart', sid: ctx.session.sid }, ctx.env.SESSION_SECRET, CALSTART_TTL);
    return { token };
  },

  async adminGetGcalStatus(ctx) {
    const cfg = await readConfig(ctx, ctx.session.sid);
    const mode = cfg.refreshToken ? 'oauth' : isHook(cfg.webhookUrl) ? 'webhook' : '';
    return { connected: !!mode, mode, connectedEmail: mode ? cfg.connectedEmail : '' };
  },

  async adminTestGcal(ctx) {
    const cfg = await readConfig(ctx, ctx.session.sid);
    if (!cfg.syncEnabled || (!cfg.refreshToken && !isHook(cfg.webhookUrl))) {
      return { success: false };
    }
    const now = saoPauloNow(ctx.now ? new Date(ctx.now) : new Date());
    const startMin = Math.min(now.minutes, 1409);
    const booking = {
      id: 'TESTE-' + Math.floor(1000 + Math.random() * 9000),
      data: now.isoDate,
      horaInicio: fromMin(startMin),
      horaFim: fromMin(startMin + 30),
      clienteNome: 'Teste de Conexão (Nail Studio Pro)',
      clienteWhatsApp: '5511999999999',
      servicoNome: 'Validação Automática de Agenda',
      valor: 0,
    };
    if (cfg.refreshToken) {
      try {
        const token = await ctx.g.calendarAccessToken(cfg.refreshToken);
        const eventId = await ctx.g.createCalendarEvent(token, buildEvent(booking));
        if (!eventId) return { success: false };
        await ctx.g.deleteCalendarEvent(token, eventId);
        return { success: true };
      } catch (e) {
        console.warn('Agenda (teste OAuth) falhou:', e && e.name, e && e.status);
        if (isRevokedTokenError(e) && !isHook(cfg.webhookUrl)) {
          return {
            success: false,
            revoked: true,
            error: 'Autorização da Google Agenda expirada ou revogada. Desconecte e conecte novamente.',
          };
        }
        if (!isHook(cfg.webhookUrl)) return { success: false };
      }
    }
    const res = await syncCalendar(ctx, 'CREATE', booking);
    if (!res || !res.eventId) return { success: false };
    const del = await syncCalendar(ctx, 'DELETE', null, res.eventId);
    return { success: !!del };
  },

  async adminDisconnectGcal(ctx) {
    await upsertConfig(ctx, ctx.session.sid, { GCAL_REFRESH_TOKEN: '', GCAL_CONNECTED_EMAIL: '', GCAL_WEBHOOK_URL: '' });
    return { success: true };
  },

  async adminSaveGcalWebhook(ctx, p) {
    const webhookUrl = String((p && p.webhookUrl) || '').trim();
    if (!isHook(webhookUrl)) {
      throw new UserError('Informe uma URL válida do Web App do Google Apps Script (iniciando com https://script.google.com/)');
    }
    await upsertConfig(ctx, ctx.session.sid, { GCAL_WEBHOOK_URL: webhookUrl });
    return { success: true };
  },
};
