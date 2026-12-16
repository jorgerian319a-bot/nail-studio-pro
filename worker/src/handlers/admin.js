// Funções do painel da manicure. Portadas de App_Manicure.html rpc() (ramos admin*).
// Sempre usam ctx.session.sid (do token); nenhum sid/token vindo dos argumentos é considerado.
import { UserError } from '../errors.js';
import {
  normalizeBrPhone, toMin, fromMin, newId, sanitizeCell, saoPauloNow,
  isValidDate, isValidTime, addDaysIso, isSafeImageUrl,
} from '../util.js';
import {
  loadStudio, publicStudio, readCategorias, readCatalogo, readAgendamentos, updateBookingRow, DEFAULT_CATEGORIAS,
} from '../studio.js';
import { syncCalendar, listCalendarEvents, isRealEventId, upsertConfig } from '../calendar.js';
import {
  validateWeeklySchedule, validateSpecialDay, readSpecialDays, writeSpecialDays,
  resolveDayRule, computeSlotsForDay,
} from '../schedule.js';

const CAT_HEAD = ['ID', 'Nome', 'Icone', 'Ordem', 'Ativo'];
const SRV_HEAD = ['ID', 'Nome', 'Descricao', 'Preco', 'DuracaoMin', 'FotoUrl', 'Categoria', 'Ativo', 'FotosExtras'];
const MAX_UPLOAD_BYTES = Math.floor(2.5 * 1024 * 1024);
const MAX_INLINE_DATAURL = 45_000;
const MIME_EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

const sidOf = (ctx) => ctx.session.sid;
const s = sanitizeCell;
// Handles como "@ana" são legítimos; só neutraliza fórmulas reais.
const noFormula = (v) => (/^[=+\-]/.test(String(v)) ? "'" + v : v);

function currentNow(ctx) {
  return saoPauloNow(ctx.now ? new Date(ctx.now) : new Date());
}

function mapAgendamentoRow(r) {
  return {
    id: r[0], data: r[1] || '', horaInicio: r[2] || '', horaFim: r[3] || '',
    clienteNome: r[4] || '', clienteWhatsApp: r[5] || '',
    servicoId: r[6] || '', servicoNome: r[7] || '', valor: Number(r[8] || 0),
    metodoPagamento: r[9] || '', statusPagamento: r[10] || '', statusReserva: r[11] || '',
    criadoEm: r[13] || '', nota: r[14] || '',
  };
}

async function dashboard(ctx) {
  const sid = sidOf(ctx);
  const [{ studio }, categorias, catalogo, agRows, horariosEspeciais] = await Promise.all([
    loadStudio(ctx.g, sid, ctx.origin),
    readCategorias(ctx.g, sid),
    readCatalogo(ctx.g, sid),
    readAgendamentos(ctx.g, sid),
    readSpecialDays(ctx.g, sid),
  ]);
  const agendamentos = [];
  for (let i = 1; i < agRows.length; i++) {
    const r = agRows[i];
    if (r && r[0]) agendamentos.push(mapAgendamentoRow(r));
  }
  agendamentos.sort((a, b) => (b.data + b.horaInicio).localeCompare(a.data + a.horaInicio));
  return {
    studio: { ...publicStudio(studio), spreadsheetUrl: studio.spreadsheetUrl, loginId: studio.loginId },
    categorias,
    catalogo,
    agendamentos,
    horariosSemana: studio.horariosSemana,
    horariosEspeciais,
  };
}

const catRow = (c) => [c.id, c.nome, c.icone, String(c.ordem), c.ativo ? 'SIM' : 'NAO'];

// Categorias e serviços padrão; fotos vazias para o frontend usar as miniaturas Figma locais.
export function defaultCatalogTabs() {
  return {
    Categorias: [CAT_HEAD, ...DEFAULT_CATEGORIAS.map(catRow)],
    Catalogo: [
      SRV_HEAD,
      ['SRV-101', 'Alongamento em Fibra de Vidro', 'Alongamento resistente com acabamento natural, curvatura perfeita e esmaltação em gel inclusa.', '160', '120', '', 'Alongamentos', 'SIM', ''],
      ['SRV-102', 'Manutenção de Alongamento', 'Manutenção completa (até 21 dias), nivelamento, cuticulagem e nova esmaltação.', '110', '90', '', 'Alongamentos', 'SIM', ''],
      ['SRV-103', 'Banho de Gel / Blindagem', 'Camada protetora de gel sobre a unha natural para maior durabilidade e brilho intenso.', '90', '60', '', 'Blindagem & Banho de Gel', 'SIM', ''],
      ['SRV-104', 'Pé e Mão Tradicional Completo', 'Cuticulagem funda, hidratação e esmaltação tradicional completa (mãos e pés).', '70', '60', '', 'Manicure & Pedicure', 'SIM', ''],
    ],
  };
}

function decodeBase64(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function validateFotosExtras(raw) {
  if (raw === undefined) return undefined;
  if (raw === null || raw === '') return [];
  if (!Array.isArray(raw)) throw new UserError('Lista de fotos extras inválida.');
  const cleaned = raw.map((u) => String(u || '').trim()).filter(Boolean);
  if (cleaned.length > 7) throw new UserError('Você pode adicionar no máximo 7 fotos extras (8 no total com a capa).');
  for (const u of cleaned) {
    if (!isSafeImageUrl(u)) throw new UserError('URL de foto inválida. Use https://, /api/photos/ ou imagem válida.');
  }
  return cleaned;
}

export const adminHandlers = {
  getAdminDashboardData: (ctx) => dashboard(ctx),

  async adminSaveCategory(ctx, catObj) {
    const sid = sidOf(ctx);
    const nome = String((catObj && catObj.nome) || '').trim();
    if (!nome) throw new UserError('Informe o nome da categoria.');
    const current = await readCategorias(ctx.g, sid);
    const rows = [CAT_HEAD];
    let updated = false;
    let oldName = null;
    for (const c of current) {
      if (catObj.id && c.id === catObj.id) {
        oldName = c.nome;
        rows.push([c.id, s(nome), s(catObj.icone || '💅'), String(catObj.ordem || c.ordem || rows.length), catObj.ativo === false ? 'NAO' : 'SIM']);
        updated = true;
      } else {
        rows.push(catRow(c));
      }
    }
    if (!updated) {
      rows.push([newId('CAT'), s(nome), s(catObj.icone || '💅'), String(catObj.ordem || rows.length), 'SIM']);
    }
    await ctx.g.writeTab(sid, 'Categorias', rows);
    if (oldName && oldName !== nome) {
      const sRows = await ctx.g.readTab(sid, 'Catalogo');
      let changed = false;
      for (let i = 1; i < sRows.length; i++) {
        if (sRows[i] && sRows[i][6] === oldName) { sRows[i][6] = s(nome); changed = true; }
      }
      if (changed) await ctx.g.writeTab(sid, 'Catalogo', sRows);
    }
    return dashboard(ctx);
  },

  async adminDeleteCategory(ctx, catId) {
    const sid = sidOf(ctx);
    const current = await readCategorias(ctx.g, sid);
    const rows = [CAT_HEAD, ...current.filter((c) => c.id !== catId).map(catRow)];
    await ctx.g.writeTab(sid, 'Categorias', rows);
    return dashboard(ctx);
  },

  async adminSeedDefaultCatalog(ctx) {
    await ctx.g.writeTab(sidOf(ctx), 'Catalogo', defaultCatalogTabs().Catalogo);
    return dashboard(ctx);
  },

  async adminSaveService(ctx, obj) {
    const sid = sidOf(ctx);
    if (!obj || !String(obj.nome || '').trim()) throw new UserError('Informe o nome do serviço.');
    const fotoUrl = String(obj.fotoUrl ?? '').trim();
    if (!isSafeImageUrl(fotoUrl)) throw new UserError('URL da foto de capa inválida.');
    const fotosExtras = validateFotosExtras(obj.fotosExtras);
    const preco = obj.preco === undefined || obj.preco === '' ? 0 : Number(obj.preco);
    if (!Number.isFinite(preco) || preco < 0) throw new UserError('Preço inválido.');
    const duracaoMin = obj.duracaoMin === undefined || obj.duracaoMin === '' ? 60 : Number(obj.duracaoMin);
    if (!Number.isFinite(duracaoMin) || duracaoMin <= 0 || duracaoMin > 720) {
      throw new UserError('Duração inválida (use entre 1 e 720 minutos).');
    }

    const rows = await ctx.g.readTab(sid, 'Catalogo');
    const out = [SRV_HEAD];
    const ativo = obj.ativo === false ? 'NAO' : 'SIM';
    const fields = (id, existingExtras = '') => {
      const extrasCell = fotosExtras !== undefined
        ? (fotosExtras.length ? JSON.stringify(fotosExtras) : '')
        : existingExtras;
      return [
        id, s(obj.nome), s(obj.descricao ?? ''), preco, duracaoMin,
        s(fotoUrl), s(obj.categoria ?? ''), ativo, extrasCell,
      ];
    };
    let updated = false;
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      if (r && r[0]) {
        if (obj.id && r[0] === obj.id) { out.push(fields(obj.id, r[8] || '')); updated = true; } else out.push(r);
      }
    }
    if (!updated) out.push(fields(newId('SRV')));
    await ctx.g.writeTab(sid, 'Catalogo', out);
    return dashboard(ctx);
  },

  async adminToggleServiceActive(ctx, srvId) {
    const sid = sidOf(ctx);
    const rows = await ctx.g.readTab(sid, 'Catalogo');
    let found = false;
    for (let i = 1; i < rows.length; i++) {
      if (rows[i] && rows[i][0] === srvId) {
        rows[i][7] = String(rows[i][7] || 'SIM').toUpperCase() === 'SIM' ? 'NAO' : 'SIM';
        found = true;
        break;
      }
    }
    if (found) {
      if (!rows[0] || !rows[0].length) rows[0] = SRV_HEAD;
      await ctx.g.writeTab(sid, 'Catalogo', rows);
    }
    return dashboard(ctx);
  },

  async adminDeleteService(ctx, id) {
    const sid = sidOf(ctx);
    const rows = await ctx.g.readTab(sid, 'Catalogo');
    const out = [SRV_HEAD];
    for (let i = 1; i < rows.length; i++) {
      if (rows[i] && rows[i][0] && rows[i][0] !== id) out.push(rows[i]);
    }
    await ctx.g.writeTab(sid, 'Catalogo', out);
    return dashboard(ctx);
  },

  async adminUploadPhoto(ctx, { dataUrl, filename } = {}) {
    const sid = sidOf(ctx);
    const raw = String(dataUrl || '').trim();
    const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(raw);
    if (!m) {
      throw new UserError('Formato de imagem inválido. Envie JPEG, PNG ou WebP.');
    }
    const mime = m[1];
    const b64 = m[2];
    if (b64.length > Math.ceil((MAX_UPLOAD_BYTES * 4) / 3) + 4) {
      throw new UserError('Imagem muito grande. O tamanho máximo é 2,5 MB.');
    }
    let bytes;
    try {
      bytes = decodeBase64(b64);
    } catch {
      throw new UserError('Imagem corrompida.');
    }
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_UPLOAD_BYTES) {
      throw new UserError('Imagem muito grande. O tamanho máximo é 2,5 MB.');
    }
    const ext = MIME_EXT[mime];

    if (ctx.env && ctx.env.PHOTOS) {
      const id = crypto.randomUUID().replace(/[^a-zA-Z0-9_-]/g, '');
      const file = `${id}.${ext}`;
      const key = `photos/${sid}/${file}`;
      await ctx.env.PHOTOS.put(key, bytes, {
        httpMetadata: { contentType: mime },
        customMetadata: filename ? { originalName: String(filename).slice(0, 120) } : undefined,
      });
      return { url: `/api/photos/${sid}/${file}`, storage: 'r2' };
    }

    if (raw.length <= MAX_INLINE_DATAURL) {
      return { url: raw, storage: 'inline' };
    }
    throw new UserError('Bucket R2 PHOTOS não configurado no Worker. Configure o bucket R2 para enviar fotos maiores que 45 KB.');
  },

  async adminUpdateBookingStatus(ctx, id, action) {
    const sid = sidOf(ctx);
    if (!['VALIDAR_PIX', 'CONCLUIR_ATENDIMENTO', 'CANCELAR_RESERVA'].includes(action)) {
      throw new UserError('Ação de reserva inválida.');
    }
    const rows = await readAgendamentos(ctx.g, sid);
    for (let i = 1; i < rows.length; i++) {
      if (rows[i] && rows[i][0] === id) {
        const curStatus = String(rows[i][11] || '').toUpperCase();
        let changes = null;
        if (action === 'VALIDAR_PIX') {
          if (curStatus === 'CANCELADO' || curStatus === 'BLOQUEADO') {
            throw new UserError('Não é possível validar Pix de uma reserva cancelada ou bloqueio.');
          }
          changes = { 10: 'PIX_CONFIRMADO', 11: 'CONFIRMADO' };
        } else if (action === 'CONCLUIR_ATENDIMENTO') {
          if (curStatus === 'CANCELADO' || curStatus === 'BLOQUEADO') {
            throw new UserError('Não é possível concluir uma reserva cancelada ou bloqueio.');
          }
          const curPay = String(rows[i][10] || '').toUpperCase();
          const isPix = curPay === 'AGUARDANDO_VALIDACAO_PIX'
            || curPay === 'CLIENTE_INFORMOU_PIX'
            || curPay === 'PIX_CONFIRMADO';
          changes = { 10: isPix ? 'PIX_CONFIRMADO' : 'PAGO_NO_STUDIO', 11: 'CONCLUIDO' };
        } else if (action === 'CANCELAR_RESERVA') {
          changes = { 11: 'CANCELADO' };
          const calId = rows[i][12];
          // Só marca depois de a Agenda confirmar; se falhar, o id fica para nova tentativa.
          if (isRealEventId(calId) && (await syncCalendar(ctx, 'DELETE', null, calId))) changes[12] = 'DELETED_' + calId;
        }
        if (changes) await updateBookingRow(ctx.g, sid, rows, i, changes);
        break;
      }
    }
    return dashboard(ctx);
  },

  async adminCreateManualBookingOrBlock(ctx, p) {
    const sid = sidOf(ctx);
    const isBlock = p && p.tipo === 'BLOQUEIO';
    if (!p || !isValidDate(p.data)) throw new UserError('Data inválida. Use AAAA-MM-DD.');
    if (!isValidTime(p.horaInicio)) throw new UserError('Horário de início inválido. Use HH:MM.');
    const id = newId(isBlock ? 'BLQ' : 'AG');
    const nowStr = new Date(ctx.now || Date.now()).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });
    if (isBlock) {
      if (!isValidTime(p.horaFim) || toMin(p.horaFim) <= toMin(p.horaInicio)) {
        throw new UserError('Horário final do bloqueio deve ser depois do início.');
      }
      await ctx.g.appendRow(sid, 'Agendamentos', [
        id, p.data, p.horaInicio, p.horaFim,
        '🔒 BLOQUEIO DE AGENDA / FOLGA', '',
        'BLOQUEIO', s(p.motivo || 'Horário Bloqueado pela Profissional'), 0, 'BLOQUEIO',
        'BLOQUEADO', 'BLOQUEADO', 'GCAL-' + id, nowStr,
      ]);
    } else {
      const clienteNome = String(p.clienteNome || '').trim();
      if (!clienteNome) throw new UserError('Informe o nome da cliente.');
      const dur = Number(p.duracaoMin || 60);
      if (!Number.isFinite(dur) || dur <= 0 || dur > 720) throw new UserError('Duração inválida.');
      const valor = p.valor === undefined || p.valor === '' ? 0 : Number(p.valor);
      if (!Number.isFinite(valor) || valor < 0) throw new UserError('Valor inválido.');
      const fimMin = toMin(p.horaInicio) + Math.round(dur);
      if (fimMin > 1440) throw new UserError('O horário final ultrapassa o fim do dia.');
      const horaFim = fromMin(fimMin);
      const phone = normalizeBrPhone(p.clienteWhatsApp);
      const servicoNome = String(p.servicoNome || 'Atendimento').trim();
      const sync = await syncCalendar(ctx, 'CREATE', {
        id, data: p.data, horaInicio: p.horaInicio, horaFim,
        clienteNome, clienteWhatsApp: phone,
        servicoNome, valor,
      });
      const row = [
        id, p.data, p.horaInicio, horaFim,
        s(clienteNome), phone,
        s(p.servicoId || 'MANUAL'), s(servicoNome), valor, p.metodoPagamento || 'NO_LOCAL',
        p.statusPagamento || 'PAGAR_NO_STUDIO', 'CONFIRMADO', (sync && sync.eventId) || 'GCAL-' + id, nowStr,
      ];
      const nota = String(p.nota ?? p.observacoes ?? '').trim().slice(0, 500);
      if (nota) row.push(s(nota));
      await ctx.g.appendRow(sid, 'Agendamentos', row);
    }
    return dashboard(ctx);
  },

  async adminSaveSettings(ctx, cfg = {}) {
    const sid = sidOf(ctx);
    const { cfgMap } = await loadStudio(ctx.g, sid, ctx.origin);
    // novoPin / novaPalavraRecuperacao / loginId são ignorados; chaves extras (HORARIOS_SEMANA,
    // TOKEN_VERSION, GCAL_*, ADMIN_PIN_HASH) são preservadas por upsertConfig.
    const keep = (k) => cfgMap[k] || '';

    const horarioInicio = String(cfg.horarioInicio || keep('HORARIO_INICIO') || '09:00').trim();
    const horarioFim = String(cfg.horarioFim || keep('HORARIO_FIM') || '19:00').trim();
    if (!isValidTime(horarioInicio) || !isValidTime(horarioFim) || toMin(horarioInicio) >= toMin(horarioFim)) {
      throw new UserError('Horários de abertura e fechamento inválidos (use HH:MM com fechamento após abertura).');
    }
    const almocoInicio = cfg.almocoInicio !== undefined ? String(cfg.almocoInicio || '').trim() : keep('ALMOCO_INICIO');
    const almocoFim = cfg.almocoFim !== undefined ? String(cfg.almocoFim || '').trim() : keep('ALMOCO_FIM');
    if ((almocoInicio && !almocoFim) || (!almocoInicio && almocoFim)) {
      throw new UserError('Informe início e fim do almoço ou deixe ambos vazios.');
    }
    if (almocoInicio && almocoFim) {
      if (!isValidTime(almocoInicio) || !isValidTime(almocoFim) || toMin(almocoInicio) >= toMin(almocoFim)) {
        throw new UserError('Horário de almoço inválido.');
      }
    }
    const rawIntervalo = cfg.intervaloMinutos !== undefined ? cfg.intervaloMinutos : (keep('INTERVALO_MINUTOS') || 60);
    const intervaloMinutos = Number(rawIntervalo);
    if (!Number.isFinite(intervaloMinutos) || intervaloMinutos < 5 || intervaloMinutos > 240) {
      throw new UserError('Intervalo entre horários deve estar entre 5 e 240 minutos.');
    }

    const ig = cfg.instagram !== undefined ? cfg.instagram : keep('INSTAGRAM_STUDIO');
    const end = cfg.endereco !== undefined ? cfg.endereco : keep('ENDERECO_STUDIO');
    const syncFlag = cfg.sincronizarAgenda !== undefined
      ? (/^(NAO|NÃO|FALSE|0)$/i.test(String(cfg.sincronizarAgenda)) ? 'NAO' : 'SIM')
      : (keep('SINCRONIZAR_AGENDA') || 'SIM');

    await upsertConfig(ctx, sid, {
      SETUP_CONCLUIDO: 'SIM',
      STUDIO_NOME: cfg.nome !== undefined ? s(cfg.nome || 'Meu Studio') : (keep('STUDIO_NOME') || 'Meu Studio'),
      PROFISSIONAL_NOME: cfg.profissional !== undefined ? s(cfg.profissional || 'Manicure') : (keep('PROFISSIONAL_NOME') || 'Manicure'),
      WHATSAPP_STUDIO: cfg.whatsapp !== undefined ? normalizeBrPhone(cfg.whatsapp) : keep('WHATSAPP_STUDIO'),
      PIX_CHAVE: cfg.pixChave !== undefined ? s(cfg.pixChave || '') : keep('PIX_CHAVE'),
      PIX_RECEBEDOR: cfg.pixRecebedor !== undefined ? s(cfg.pixRecebedor || '') : keep('PIX_RECEBEDOR'),
      PIX_CIDADE: cfg.pixCidade !== undefined ? s(cfg.pixCidade || 'SAO PAULO') : (keep('PIX_CIDADE') || 'SAO PAULO'),
      TEMA_COR: cfg.temaCor !== undefined ? s(cfg.temaCor || 'pink-gold') : (keep('TEMA_COR') || 'pink-gold'),
      HORARIO_INICIO: horarioInicio,
      HORARIO_FIM: horarioFim,
      ALMOCO_INICIO: almocoInicio,
      ALMOCO_FIM: almocoFim,
      DIAS_ATENDIMENTO: cfg.diasAtendimento !== undefined ? String(cfg.diasAtendimento) : (keep('DIAS_ATENDIMENTO') || '1,2,3,4,5,6'),
      INTERVALO_MINUTOS: String(Math.round(intervaloMinutos)),
      SINCRONIZAR_AGENDA: syncFlag,
      INSTAGRAM_STUDIO: noFormula(ig),
      ENDERECO_STUDIO: noFormula(end),
      TERMO_ACEITO_EM: keep('TERMO_ACEITO_EM') || new Date(ctx.now || Date.now()).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' }),
    });
    return dashboard(ctx);
  },

  async adminSaveWeeklySchedule(ctx, payload) {
    const sid = sidOf(ctx);
    const input = payload && payload.horariosSemana ? payload.horariosSemana : payload;
    const normalized = validateWeeklySchedule(input);
    const diasAtivos = Object.keys(normalized).filter((k) => normalized[k].ativo).join(',');
    await upsertConfig(ctx, sid, {
      HORARIOS_SEMANA: JSON.stringify(normalized),
      DIAS_ATENDIMENTO: diasAtivos,
    });
    return dashboard(ctx);
  },

  async adminSaveSpecialDay(ctx, p) {
    const sid = sidOf(ctx);
    const entry = validateSpecialDay(p);
    const list = await readSpecialDays(ctx.g, sid);
    const next = list.filter((d) => d.data !== entry.data);
    next.push(entry);
    await writeSpecialDays(ctx.g, sid, next);
    return dashboard(ctx);
  },

  async adminDeleteSpecialDay(ctx, p) {
    const sid = sidOf(ctx);
    const data = typeof p === 'string' ? p.trim() : String((p && p.data) || '').trim();
    if (!isValidDate(data)) throw new UserError('Data inválida. Use AAAA-MM-DD.');
    const list = await readSpecialDays(ctx.g, sid);
    const next = list.filter((d) => d.data !== data);
    await writeSpecialDays(ctx.g, sid, next);
    return dashboard(ctx);
  },

  async adminBlockDateRange(ctx, { dataInicio, dataFim, motivo } = {}) {
    const sid = sidOf(ctx);
    const ini = String(dataInicio || '').trim();
    const fim = String(dataFim || '').trim();
    if (!isValidDate(ini) || !isValidDate(fim)) throw new UserError('Informe data inicial e final válidas (AAAA-MM-DD).');
    if (ini > fim) throw new UserError('A data final deve ser igual ou posterior à data inicial.');
    const [y1, m1, d1] = ini.split('-').map(Number);
    const [y2, m2, d2] = fim.split('-').map(Number);
    const totalDays = Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86_400_000) + 1;
    if (totalDays > 60) throw new UserError('O bloqueio por período aceita no máximo 60 dias por vez.');

    const cleanMotivo = String(motivo || '').trim().slice(0, 120);
    const list = await readSpecialDays(ctx.g, sid);
    const byDate = new Map(list.map((d) => [d.data, d]));
    for (let i = 0; i < totalDays; i++) {
      const data = addDaysIso(ini, i);
      byDate.set(data, {
        data, tipo: 'FECHADO', inicio: '', fim: '', pausaInicio: '', pausaFim: '', horarios: [], motivo: cleanMotivo,
      });
    }
    await writeSpecialDays(ctx.g, sid, [...byDate.values()]);
    const dash = await dashboard(ctx);
    return { ...dash, blockedCount: totalDays };
  },

  async adminGetDayAgenda(ctx, p) {
    const sid = sidOf(ctx);
    const data = typeof p === 'string' ? p.trim() : String((p && p.data) || '').trim();
    if (!isValidDate(data)) throw new UserError('Data inválida. Use AAAA-MM-DD.');
    const [{ studio, cfgMap }, specialDays, agRows] = await Promise.all([
      loadStudio(ctx.g, sid, ctx.origin),
      readSpecialDays(ctx.g, sid),
      readAgendamentos(ctx.g, sid),
    ]);
    const eventosAgenda = await listCalendarEvents(ctx.env, ctx.g, cfgMap, data);
    const rule = resolveDayRule(studio, specialDays, data);
    const slotsDisponiveis = computeSlotsForDay({
      studio, rule, agRows, calendarEvents: eventosAgenda, dateStr: data, duracaoMin: 0, nowInfo: currentNow(ctx),
    });
    const agendamentos = [];
    for (let i = 1; i < agRows.length; i++) {
      const r = agRows[i];
      if (r && r[0] && r[1] === data) agendamentos.push(mapAgendamentoRow(r));
    }
    agendamentos.sort((a, b) => a.horaInicio.localeCompare(b.horaInicio));
    return {
      data,
      regraAplicada: rule.origem,
      horariosConfig: rule,
      slotsDisponiveis,
      agendamentos,
      eventosAgenda,
    };
  },

  async adminGetSlots(ctx, p, durArg) {
    const sid = sidOf(ctx);
    let data, duracaoMin = 0, servicoId = '';
    if (p && typeof p === 'object') {
      data = String(p.data || '').trim();
      duracaoMin = Number(p.duracaoMinutos || p.duracaoMin || 0) || 0;
      servicoId = String(p.servicoId || '').trim();
    } else {
      data = String(p || '').trim();
      duracaoMin = Number(durArg || 0) || 0;
    }
    if (!isValidDate(data)) throw new UserError('Data inválida. Use AAAA-MM-DD.');
    const [{ studio, cfgMap }, specialDays, agRows, catalogo] = await Promise.all([
      loadStudio(ctx.g, sid, ctx.origin),
      readSpecialDays(ctx.g, sid),
      readAgendamentos(ctx.g, sid),
      !duracaoMin && servicoId ? readCatalogo(ctx.g, sid) : Promise.resolve([]),
    ]);
    if (!duracaoMin && servicoId) {
      const srv = catalogo.find((x) => x.id === servicoId);
      if (srv) duracaoMin = srv.duracaoMin;
    }
    const eventosAgenda = await listCalendarEvents(ctx.env, ctx.g, cfgMap, data);
    const rule = resolveDayRule(studio, specialDays, data);
    const slots = computeSlotsForDay({
      studio, rule, agRows, calendarEvents: eventosAgenda, dateStr: data, duracaoMin, nowInfo: currentNow(ctx),
    });
    return { data, slots };
  },

  async adminRescheduleBooking(ctx, { id, novaData, novaHora } = {}) {
    const sid = sidOf(ctx);
    if (!id) throw new UserError('Informe o código da reserva.');
    if (!isValidDate(novaData)) throw new UserError('Nova data inválida. Use AAAA-MM-DD.');
    if (!isValidTime(novaHora)) throw new UserError('Novo horário inválido. Use HH:MM.');

    const rows = await readAgendamentos(ctx.g, sid);
    const idx = rows.findIndex((r, i) => i > 0 && r && r[0] === id);
    if (idx <= 0) throw new UserError('Reserva não encontrada.');
    const row = rows[idx];
    const st = String(row[11] || '').toUpperCase();
    if (st === 'CANCELADO' || st === 'CONCLUIDO') {
      throw new UserError('Não é possível reagendar uma reserva cancelada ou concluída.');
    }

    const dur = Math.max(15, toMin(row[3]) - toMin(row[2]));
    const newStart = toMin(novaHora);
    const newEnd = newStart + dur;
    if (newEnd > 1440) throw new UserError('O novo horário ultrapassa o fim do dia.');
    const novaHoraFim = fromMin(newEnd);

    for (let i = 1; i < rows.length; i++) {
      if (i === idx) continue;
      const other = rows[i];
      if (!other || other[1] !== novaData || String(other[11] || '').toUpperCase() === 'CANCELADO') continue;
      const os = toMin(other[2]);
      const oe = toMin(other[3]);
      if (newStart < oe && newEnd > os) {
        throw new UserError('Conflito de horário: já existe um compromisso neste intervalo.');
      }
    }

    await updateBookingRow(ctx.g, sid, rows, idx, { 1: novaData, 2: novaHora, 3: novaHoraFim });

    const calId = row[12];
    if (isRealEventId(calId)) {
      await syncCalendar(ctx, 'UPDATE', {
        id: row[0],
        data: novaData,
        horaInicio: novaHora,
        horaFim: novaHoraFim,
        clienteNome: row[4] || '',
        clienteWhatsApp: row[5] || '',
        servicoNome: row[7] || '',
        valor: Number(row[8] || 0),
      }, calId);
    }
    return dashboard(ctx);
  },

  async adminSaveBookingNote(ctx, { id, nota } = {}) {
    const sid = sidOf(ctx);
    if (!id) throw new UserError('Informe o código da reserva.');
    const cleanNota = String(nota ?? '').trim().slice(0, 500);
    const rows = await readAgendamentos(ctx.g, sid);
    const idx = rows.findIndex((r, i) => i > 0 && r && r[0] === id);
    if (idx <= 0) throw new UserError('Reserva não encontrada.');
    await updateBookingRow(ctx.g, sid, rows, idx, { 14: s(cleanNota) });
    return dashboard(ctx);
  },
};
