// Funções públicas da página da cliente (sem login). Portadas de Pagina_Cliente.html rpc().
import { UserError } from '../errors.js';
import {
  normalizeBrPhone, newId, saoPauloNow, sanitizeCell, isValidDate, isValidTime,
} from '../util.js';
import { buildPixBrCode } from '../pix.js';
import {
  loadStudio, publicStudio, assertKnownStudio, readCategorias, readCatalogo, readAgendamentos, updateBookingRow,
} from '../studio.js';
import { syncCalendar, listCalendarEvents, isRealEventId } from '../calendar.js';
import {
  readSpecialDays, resolveDayRule, computeSlotsForDay, computeOpenDates,
} from '../schedule.js';

const PAYMENT_METHODS = ['NO_LOCAL', 'PIX_TOTAL', 'PIX_SINAL_50'];
const activeSlotLocks = new Map();

function currentNow(ctx) {
  const n = ctx.now ? new Date(ctx.now) : new Date();
  return saoPauloNow(n);
}

function waPhone(p) { return '55' + normalizeBrPhone(p); }

async function known(ctx) {
  await assertKnownStudio(ctx.g, ctx.env, ctx.sid);
  return loadStudio(ctx.g, ctx.sid, ctx.origin);
}

// Lock atômico em D1 (quando disponível) ou memória + KV por (sid, data, hora) contra cliques simultâneos.
async function withSlotLock(ctx, key, fn) {
  if (activeSlotLocks.has(key)) {
    throw new UserError('Horário indisponível: este horário acabou de ser preenchido! Escolha outro horário.');
  }
  activeSlotLocks.set(key, Date.now());
  let d1Locked = false;
  if (ctx.g && typeof ctx.g.acquireSlotLock === 'function') {
    const ok = await ctx.g.acquireSlotLock(key, 15000);
    if (!ok) {
      activeSlotLocks.delete(key);
      throw new UserError('Horário indisponível: este horário acabou de ser preenchido! Escolha outro horário.');
    }
    d1Locked = true;
  }
  const kv = !d1Locked && ((ctx.env && (ctx.env.BOOKING_LOCK || ctx.env.RATE_LIMIT)) || null);
  const kvKey = `lock:${key}`;
  let kvAcquired = false;
  if (kv) {
    try {
      const existing = await kv.get(kvKey);
      if (existing) {
        activeSlotLocks.delete(key);
        throw new UserError('Horário indisponível: este horário acabou de ser preenchido! Escolha outro horário.');
      }
      await kv.put(kvKey, '1', { expirationTtl: 60 });
      kvAcquired = true;
    } catch (e) {
      if (e instanceof UserError) throw e;
      console.warn('booking lock KV indisponível:', e && e.message);
    }
  }
  try {
    return await fn();
  } finally {
    activeSlotLocks.delete(key);
    if (d1Locked) {
      await ctx.g.releaseSlotLock(key);
    }
    if (kv && kvAcquired) {
      try { await kv.delete(kvKey); } catch {}
    }
  }
}

async function computeSlotsWithSources(ctx, studio, cfgMap, dateStr, duracaoMin) {
  if (!isValidDate(dateStr)) throw new UserError('Data inválida.');
  const [specialDays, agRows, calendarEvents] = await Promise.all([
    readSpecialDays(ctx.g, ctx.sid),
    readAgendamentos(ctx.g, ctx.sid),
    listCalendarEvents(ctx.env, ctx.g, cfgMap, dateStr),
  ]);
  const rule = resolveDayRule(studio, specialDays, dateStr);
  return computeSlotsForDay({
    studio, rule, agRows, calendarEvents, dateStr, duracaoMin, nowInfo: currentNow(ctx),
  });
}

// Reserva `reservaId` cujo WhatsApp bate com `phone` (últimos 8 dígitos). Telefone obrigatório:
// sem ele qualquer um mexeria em qualquer reserva.
async function findOwnBooking(ctx, reservaId, phone) {
  const clean = normalizeBrPhone(phone);
  if (clean.length < 10) throw new UserError('Informe o WhatsApp usado na reserva.');
  const last8 = clean.slice(-8);
  const rows = await readAgendamentos(ctx.g, ctx.sid);
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    if (!row || !row[0] || String(row[11] || '').toUpperCase() === 'BLOQUEADO') continue;
    if (row[0] === reservaId && normalizeBrPhone(row[5] || '').slice(-8) === last8) return { rows, i };
  }
  throw new UserError('Reserva não localizada.');
}

const roundMoney = (v) => Math.round((Number(v) || 0) * 100) / 100;

const pixFor = (studio, valor, id) =>
  (String(studio.pixChave || '').trim()
    ? buildPixBrCode(studio.pixChave, studio.pixRecebedor, studio.pixCidade, valor, id)
    : '');

export const publicHandlers = {
  async getPublicBootstrapData(ctx) {
    const { studio } = await known(ctx);
    const [categoriasAll, catalogoAll, specialDays, agRows] = await Promise.all([
      readCategorias(ctx.g, ctx.sid),
      readCatalogo(ctx.g, ctx.sid),
      readSpecialDays(ctx.g, ctx.sid),
      readAgendamentos(ctx.g, ctx.sid),
    ]);
    const categorias = categoriasAll.filter((c) => c.ativo);
    const catalogo = catalogoAll.filter((s) => s.ativo);
    const nowInfo = currentNow(ctx);
    const horariosEspeciais = specialDays.filter((d) => d.data >= nowInfo.isoDate);
    const diasAbertos = computeOpenDates({
      studio, specialDays, agRows, catalogo, nowInfo, windowDays: 30,
    });
    return {
      studio: publicStudio(studio),
      categorias,
      catalogo,
      horariosSemana: studio.horariosSemana,
      horariosEspeciais,
      diasAbertos,
      openDates: diasAbertos,
    };
  },

  // Aceita (dateStr, srvId) legado ou ({ data, servicoId, duracaoMinutos }) da v4.
  async getAvailableSlotsForDate(ctx, arg1, arg2) {
    const { studio, cfgMap } = await known(ctx);
    let dateStr, srvId, duracaoMin = 0;
    if (arg1 && typeof arg1 === 'object') {
      dateStr = arg1.data;
      srvId = arg1.servicoId;
      duracaoMin = Number(arg1.duracaoMinutos || arg1.duracaoMin || 0) || 0;
    } else {
      dateStr = arg1;
      srvId = arg2;
    }
    if (!isValidDate(dateStr)) throw new UserError('Data inválida.');
    if (!duracaoMin && srvId) {
      const catalogo = await readCatalogo(ctx.g, ctx.sid);
      const srv = catalogo.find((s) => s.id === srvId);
      duracaoMin = srv ? srv.duracaoMin : 0;
    }
    return computeSlotsWithSources(ctx, studio, cfgMap, dateStr, duracaoMin);
  },

  async createCustomerBooking(ctx, p) {
    const { studio, cfgMap } = await known(ctx);
    p = p || {};
    const metodo = String(p.metodoPagamento || '');
    if (!p.data || !p.horaInicio || !p.servicoId) throw new UserError('Dados da reserva incompletos.');
    if (!isValidDate(p.data)) throw new UserError('Data inválida.');
    if (!isValidTime(p.horaInicio)) throw new UserError('Horário inválido.');
    if (!PAYMENT_METHODS.includes(metodo)) throw new UserError('Forma de pagamento inválida.');
    const nome = String(p.clienteNome || '').trim();
    if (nome.length < 2 || nome.length > 80) throw new UserError('Informe seu nome (2 a 80 caracteres).');
    const phoneLocal = normalizeBrPhone(p.clienteWhatsApp);
    if (phoneLocal.length < 10 || phoneLocal.length > 11) throw new UserError('Informe um WhatsApp válido com DDD.');

    const catalogo = await readCatalogo(ctx.g, ctx.sid);
    const srv = catalogo.find((s) => s.id === p.servicoId);
    if (!srv || srv.ativo === false) throw new UserError('Procedimento não encontrado ou indisponível.');

    const id = newId('AG');
    const isPix = metodo.includes('PIX');
    if (isPix && !String(studio.pixChave || '').trim()) {
      throw new UserError('Este studio ainda não configurou chave Pix. Escolha pagar no local.');
    }
    const statusPag = isPix ? 'AGUARDANDO_VALIDACAO_PIX' : 'PAGAR_NO_STUDIO';
    const nowStr = new Date(ctx.now || Date.now()).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });
    const phone = waPhone(p.clienteWhatsApp);
    const placeholderEventId = 'GCAL-' + id;

    const obs = String(p.observacoes ?? p.nota ?? '').trim().slice(0, 500);

    // 1. Lock por (sid, data) + releitura fresca + gravação ANTES do Google Calendar (elimina TOCTOU e sobreposição de durações).
    const slot = await withSlotLock(ctx, `${ctx.sid}|${p.data}`, async () => {
      const slots = await computeSlotsWithSources(ctx, studio, cfgMap, p.data, srv.duracaoMin);
      const picked = slots.find((s) => s.horaInicio === p.horaInicio);
      if (!picked || !picked.disponivel) {
        throw new UserError('Horário indisponível: este horário acabou de ser preenchido! Escolha outro horário.');
      }
      const row = [
        id, p.data, p.horaInicio, picked.horaFim, sanitizeCell(nome), phone,
        srv.id, sanitizeCell(srv.nome), srv.preco, metodo, statusPag, 'RESERVADO', placeholderEventId, nowStr,
      ];
      if (obs) row.push(sanitizeCell(obs));
      await ctx.g.appendRow(ctx.sid, 'Agendamentos', row);
      return picked;
    });

    // 2. Sincroniza Google Calendar de forma best-effort e atualiza somente a coluna M (CalendarEventID).
    const sync = await syncCalendar(ctx, 'CREATE', {
      id, data: p.data, horaInicio: p.horaInicio, horaFim: slot.horaFim,
      clienteNome: nome, clienteWhatsApp: phone,
      servicoNome: srv.nome, valor: srv.preco, metodoPagamento: metodo,
    });
    if (sync && sync.eventId) {
      try {
        const idCol = await ctx.g.readRange(ctx.sid, 'Agendamentos!A:A');
        const idx = idCol.findIndex((r, i) => i > 0 && r && r[0] === id);
        if (idx > 0) {
          await ctx.g.updateRange(ctx.sid, `Agendamentos!M${idx + 1}`, [[sync.eventId]]);
        }
      } catch (e) {
        console.warn('Falha ao gravar CalendarEventID após reserva:', e && e.name);
      }
    }

    const valorCobradoAgora = metodo === 'PIX_SINAL_50' ? roundMoney(srv.preco / 2) : roundMoney(srv.preco);
    return {
      success: true,
      reserva: {
        id, data: p.data, horaInicio: p.horaInicio, horaFim: slot.horaFim,
        clienteNome: nome, clienteWhatsApp: phone, servicoNome: srv.nome,
        valorTotal: srv.preco, valorCobradoAgora,
        metodoPagamento: metodo, statusPagamento: statusPag,
        pixCopiaECola: isPix ? pixFor(studio, valorCobradoAgora, id) : '', whatsappStudio: studio.whatsapp,
      },
    };
  },

  async getClientBookingsByPhone(ctx, rawPhone) {
    const { studio } = await known(ctx);
    const phone = normalizeBrPhone(rawPhone);
    if (!phone || phone.length < 10) return [];
    const last8 = phone.slice(-8);
    const agRows = await readAgendamentos(ctx.g, ctx.sid);
    const found = [];
    for (let i = 1; i < agRows.length; i++) {
      const r = agRows[i];
      if (!r || !r[0] || String(r[11] || '').toUpperCase() === 'BLOQUEADO') continue;
      const rowPhone = normalizeBrPhone(r[5] || '');
      if (!rowPhone || rowPhone.slice(-8) !== last8) continue;
      const valorTotal = Number(r[8] || 0);
      const metodo = r[9] || 'NO_LOCAL';
      const valorCobradoAgora = metodo === 'PIX_SINAL_50' ? roundMoney(valorTotal / 2) : roundMoney(valorTotal);
      found.push({
        id: r[0], data: r[1] || '', horaInicio: r[2] || '', horaFim: r[3] || '',
        clienteNome: r[4] || '', clienteWhatsApp: r[5] || '',
        servicoId: r[6] || '', servicoNome: r[7] || '',
        valorTotal, valorCobradoAgora,
        metodoPagamento: metodo, statusPagamento: r[10] || '', statusReserva: r[11] || 'RESERVADO',
        pixCopiaECola: metodo.includes('PIX') ? pixFor(studio, valorCobradoAgora, r[0]) : '',
        whatsappStudio: studio.whatsapp,
      });
    }
    return found.sort((a, b) => (b.data + b.horaInicio).localeCompare(a.data + a.horaInicio));
  },

  async cancelCustomerBooking(ctx, reservaId, phone) {
    await known(ctx);
    const { rows, i } = await findOwnBooking(ctx, reservaId, phone);
    const row = rows[i];
    const st = String(row[11] || '').toUpperCase();
    if (st === 'CONCLUIDO') {
      throw new UserError('Este atendimento já foi concluído e não pode ser cancelado.');
    }
    const calId = row[12];
    if (st === 'CANCELADO' && !isRealEventId(calId)) {
      return { success: true };
    }
    const changes = { 11: 'CANCELADO' };
    // Só marca depois de a Agenda confirmar; se falhar, o id fica para nova tentativa.
    if (isRealEventId(calId) && (await syncCalendar(ctx, 'DELETE', null, calId))) changes[12] = 'DELETED_' + calId;
    await updateBookingRow(ctx.g, ctx.sid, rows, i, changes);
    return { success: true };
  },

  async notifyPixPaidByCustomer(ctx, reservaId, phone) {
    await known(ctx);
    const { rows, i } = await findOwnBooking(ctx, reservaId, phone);
    const row = rows[i];
    if (String(row[11] || '').toUpperCase() === 'CANCELADO') throw new UserError('Esta reserva foi cancelada.');
    // Só uma reserva esperando validação muda (Pix já confirmado ou já avisado: nada a gravar).
    if (row[10] === 'AGUARDANDO_VALIDACAO_PIX') {
      await updateBookingRow(ctx.g, ctx.sid, rows, i, { 10: 'CLIENTE_INFORMOU_PIX' });
    }
    return { success: true };
  },
};
