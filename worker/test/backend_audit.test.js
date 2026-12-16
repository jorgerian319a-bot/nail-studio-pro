import { describe, it, expect, beforeEach, vi } from 'vitest';
import { buildPixBrCode, cleanPixKey } from '../src/pix.js';
import { createD1Store } from '../src/d1Store.js';
import { createFakeGoogle } from './fakeGoogle.js';
import { createGoogle, resetGoogleTokenCache } from '../src/google.js';
import { calendarHandlers as cal, syncCalendar, listCalendarEvents } from '../src/calendar.js';
import { handleOAuthStart, handleOAuthCallback } from '../src/oauth.js';
import { publicHandlers as pub } from '../src/handlers/public.js';
import { adminHandlers as adm } from '../src/handlers/admin.js';
import { authHandlers } from '../src/handlers/auth.js';
import { onboardingHandlers } from '../src/handlers/onboarding.js';
import { handleRpc } from '../src/rpc.js';
import { signToken } from '../src/session.js';
import { normalizeBrPhone, fromMin, hashPin } from '../src/util.js';
import { AuthError, UserError } from '../src/errors.js';

function crc16Ccitt(str) {
  let crc = 0xFFFF;
  for (let i = 0; i < str.length; i++) {
    crc ^= str.charCodeAt(i) << 8;
    for (let b = 0; b < 8; b++) {
      crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) & 0xFFFF : (crc << 1) & 0xFFFF;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

function parseEmv(payload) {
  const fields = {};
  let i = 0;
  while (i < payload.length) {
    const id = payload.slice(i, i + 2);
    const len = Number(payload.slice(i + 2, i + 4));
    const val = payload.slice(i + 4, i + 4 + len);
    expect(val.length).toBe(len);
    fields[id] = val;
    i += 4 + len;
  }
  return fields;
}

function makeFakeD1() {
  const tabRows = new Map();
  const studios = new Map();
  const locks = new Map();

  function makeStmt(sql, binds = []) {
    const runOne = () => {
      const s = sql.trim();
      if (s.startsWith('DELETE FROM tab_rows')) {
        const [sid, tab] = binds;
        for (const k of [...tabRows.keys()]) {
          if (k.startsWith(`${sid}|${tab}|`)) tabRows.delete(k);
        }
        return { success: true, meta: { changes: 1 } };
      }
      if (s.startsWith('DELETE FROM studios')) {
        studios.clear();
        return { success: true, meta: { changes: 1 } };
      }
      if (s.startsWith('INSERT INTO tab_rows') && s.includes('COALESCE')) {
        const [sid, tab, , , json] = binds;
        let max = 0;
        for (const k of tabRows.keys()) {
          if (k.startsWith(`${sid}|${tab}|`)) {
            const idx = Number(k.split('|')[2]);
            if (idx > max) max = idx;
          }
        }
        tabRows.set(`${sid}|${tab}|${max + 1}`, json);
        return { success: true, meta: { changes: 1 } };
      }
      if (s.startsWith('INSERT INTO tab_rows') || s.startsWith('INSERT OR REPLACE INTO tab_rows')) {
        const [sid, tab, idx, json] = binds;
        tabRows.set(`${sid}|${tab}|${idx}`, json);
        return { success: true, meta: { changes: 1 } };
      }
      if (s.startsWith('INSERT OR IGNORE INTO tab_rows')) {
        const [sid, tab, json] = binds;
        const key = `${sid}|${tab}|1`;
        if (!tabRows.has(key)) tabRows.set(key, json);
        return { success: true, meta: { changes: 1 } };
      }
      if (s.startsWith('INSERT OR REPLACE INTO studios')) {
        studios.set(binds[0], { id: binds[0], email: binds[1], profissional: binds[2], nome: binds[3] });
        return { success: true, meta: { changes: 1 } };
      }
      if (s.startsWith('DELETE FROM slot_locks WHERE expires_at')) {
        const [now] = binds;
        for (const [k, exp] of [...locks.entries()]) {
          if (exp <= now) locks.delete(k);
        }
        return { success: true, meta: { changes: 1 } };
      }
      if (s.startsWith('INSERT OR IGNORE INTO slot_locks')) {
        const [k, exp] = binds;
        if (locks.has(k)) return { success: true, meta: { changes: 0 } };
        locks.set(k, exp);
        return { success: true, meta: { changes: 1 } };
      }
      if (s.startsWith('DELETE FROM slot_locks WHERE lock_key')) {
        locks.delete(binds[0]);
        return { success: true, meta: { changes: 1 } };
      }
      return { success: true, meta: { changes: 0 } };
    };

    const allOne = () => {
      const s = sql.trim();
      if (s.includes('FROM tab_rows') && s.includes('row_index >=')) {
        const [sid, tab, rStart, rEnd] = binds;
        const results = [];
        for (const [k, json] of tabRows.entries()) {
          if (!k.startsWith(`${sid}|${tab}|`)) continue;
          const idx = Number(k.split('|')[2]);
          if (idx >= rStart && (rEnd === undefined || idx <= rEnd)) {
            results.push({ row_index: idx, cells_json: json });
          }
        }
        results.sort((a, b) => a.row_index - b.row_index);
        return { results };
      }
      if (s.includes('FROM tab_rows')) {
        const [sid, tab] = binds;
        const results = [];
        for (const [k, json] of tabRows.entries()) {
          if (!k.startsWith(`${sid}|${tab}|`)) continue;
          results.push({ row_index: Number(k.split('|')[2]), cells_json: json });
        }
        results.sort((a, b) => a.row_index - b.row_index);
        return { results };
      }
      return { results: [] };
    };

    return {
      bind(...args) { return makeStmt(sql, args); },
      async run() { return runOne(); },
      async all() { return allOne(); },
      async first() {
        const r = allOne().results;
        return r.length ? r[0] : null;
      },
      _exec: runOne,
    };
  }

  return {
    prepare(sql) { return makeStmt(sql); },
    async batch(stmts) { return stmts.map((st) => st._exec()); },
    _tabRows: tabRows,
    _studios: studios,
  };
}

describe('Auditoria Pix EMV Bacen (pix.js)', () => {
  it('normaliza corretamente CPF, CNPJ, celular (incl. DDD 55), fixo, e-mail, EVP e apóstrofo legado', () => {
    // CPF formatado começando com DDD+9 NÃO pode virar telefone!
    expect(cleanPixKey('119.456.789-41')).toBe('11945678941');
    // CPF numérico válido começando com 119 é reconhecido via dígito verificador!
    expect(cleanPixKey('11945678941')).toBe('11945678941');
    // Celular formatado com parênteses mesmo com dígitos que passam mod-11 é tratado como celular!
    expect(cleanPixKey('(11) 94567-8941')).toBe('+5511945678941');
    // Celular do RS com DDD 55!
    expect(cleanPixKey('55991234567')).toBe('+5555991234567');
    expect(cleanPixKey('(55) 99123-4567')).toBe('+5555991234567');
    // Telefone já com +55 ou 55 e com apóstrofo legado
    expect(cleanPixKey("'+5511987654321")).toBe('+5511987654321');
    expect(cleanPixKey('5511987654321')).toBe('+5511987654321');
    // Telefone fixo 10 dígitos
    expect(cleanPixKey('(11) 3333-4444')).toBe('+551133334444');
    // CNPJ
    expect(cleanPixKey('12.345.678/0001-99')).toBe('12345678000199');
    // E-mail e EVP UUID
    expect(cleanPixKey('  Ana@Studio.COM ')).toBe('ana@studio.com');
    expect(cleanPixKey('123E4567-E89B-12D3-A456-426614174000')).toBe('123e4567-e89b-12d3-a456-426614174000');
  });

  it('gera BR Code EMV completo com IDs Bacen, txid limpo, ASCII puro e CRC16-CCITT exato', () => {
    const br = buildPixBrCode('(55) 99123-4567', 'Studio Ção & Unhas 💅', 'São José dos Campos', 89.5, 'AG-483920');
    const bodyWithoutCrc = br.slice(0, -4);
    const crc = br.slice(-4);
    expect(crc).toBe(crc16Ccitt(bodyWithoutCrc));

    const f = parseEmv(br);
    expect(f['00']).toBe('01');
    const mai = parseEmv(f['26']);
    expect(mai['00']).toBe('br.gov.bcb.pix');
    expect(mai['01']).toBe('+5555991234567');
    expect(f['52']).toBe('0000');
    expect(f['53']).toBe('986');
    expect(f['54']).toBe('89.50');
    expect(f['58']).toBe('BR');
    expect(f['59']).toBe('STUDIO CAO & UNHAS');
    expect(f['60']).toBe('SAO JOSE DOS CA');
    expect(parseEmv(f['62'])['05']).toBe('AG483920');
    expect(f['63']).toBe(crc);

    // Sem txid e com nome só de emojis / valor inválido
    const br2 = buildPixBrCode('ana@studio.com', '💅✨', '  ', NaN);
    const f2 = parseEmv(br2);
    expect(f2['54']).toBeUndefined();
    expect(f2['59']).toBe('STUDIO NAILS');
    expect(f2['60']).toBe('SAO PAULO');
    expect(parseEmv(f2['62'])['05']).toBe('***');
    expect(br2.slice(-4)).toBe(crc16Ccitt(br2.slice(0, -4)));
  });
});

describe('Auditoria D1 Store (d1Store.js) + fluxos OAuth/Calendar sobre D1', () => {
  it('lida com buracos em row_index, tabela vazia, sync de studios em writeTab e sem apóstrofo em +55', async () => {
    const db = makeFakeD1();
    const env = { SESSION_SECRET: 's'.repeat(32) };
    const store = createD1Store(db, env);

    // Tabela vazia
    expect(await store.readTab('st_1', 'Inexistente')).toEqual([]);
    expect(await store.readRange('st_1', 'Inexistente!A1:B5')).toEqual([]);

    // Buracos em row_index (linhas 1, 2 e 5)
    db._tabRows.set('st_1|Agendamentos|1', JSON.stringify(['ID', 'Data']));
    db._tabRows.set('st_1|Agendamentos|2', JSON.stringify(['AG-1', '2030-01-07']));
    db._tabRows.set('st_1|Agendamentos|5', JSON.stringify(['AG-5', '2030-01-08']));

    const tab = await store.readTab('st_1', 'Agendamentos');
    expect(tab).toHaveLength(5);
    expect(tab[2]).toEqual([]);
    expect(tab[4]).toEqual(['AG-5', '2030-01-08']);

    // readRange com rowEnd além da última linha não gera linhas vazias fantasma no final
    const rng = await store.readRange('st_1', 'Agendamentos!A2:B10');
    expect(rng).toHaveLength(4); // linhas 2, 3, 4, 5
    expect(rng[0]).toEqual(['AG-1', '2030-01-07']);
    expect(rng[3]).toEqual(['AG-5', '2030-01-08']);

    // writeTab em Contas_Manicures sincroniza a tabela studios
    await store.writeTab('__MASTER__', 'Contas_Manicures', [
      ['Email', 'Profissional', 'Studio', 'SpreadsheetID'],
      ['a@x.com', 'Ana', 'Studio A', 'st_aaa'],
      ['b@x.com', 'Bia', 'Studio B', 'st_bbb'],
    ]);
    expect(db._studios.size).toBe(2);
    expect(db._studios.get('st_aaa')).toMatchObject({ email: 'a@x.com', nome: 'Studio A' });

    // Rewrite removendo st_bbb reflete em studios
    await store.writeTab('__MASTER__', 'Contas_Manicures', [
      ['Email', 'Profissional', 'Studio', 'SpreadsheetID'],
      ['a@x.com', 'Ana', 'Studio A', 'st_aaa'],
    ]);
    expect(db._studios.size).toBe(1);
    expect(db._studios.has('st_bbb')).toBe(false);

    // sanitizeCell('+5511999998888') gravado no D1 não fica com apóstrofo literal
    await store.writeTab('st_aaa', 'Configuracoes', [
      ['Chave', 'Valor', 'Descricao'],
      ['PIX_CHAVE', "'+5511999998888", ''],
    ]);
    const cfg = await store.readTab('st_aaa', 'Configuracoes');
    expect(cfg[1][1]).toBe('+5511999998888');
  });

  it('executa OAuth calendar + adminTestGcal + syncCalendar + listCalendarEvents + adminDisconnectGcal sobre D1', async () => {
    resetGoogleTokenCache();
    const db = makeFakeD1();
    const env = {
      SESSION_SECRET: 's'.repeat(32),
      GOOGLE_CLIENT_ID: 'cid-d1',
      GOOGLE_CLIENT_SECRET: 'csec-d1',
    };
    const fake = createFakeGoogle({}, {
      userinfo: { email: 'd1@studio.com', verified_email: true, name: 'Ana D1' },
      calendarEvents: [
        { id: 'ext-1', summary: 'Almoço fora', start: { dateTime: '2030-01-07T14:00:00-03:00' }, end: { dateTime: '2030-01-07T15:00:00-03:00' } },
      ],
    });
    const store = createD1Store(db, env, createGoogle(env, fake.fetch));

    // Cria conta no D1
    const reg = await onboardingHandlers.registerStudioDirect(
      { env, g: store, origin: 'https://nail.test', waitUntil() {} },
      { email: 'd1@studio.com', studioNome: 'Studio D1', profissionalNome: 'Ana', whatsapp: '11988887777', pin: '2580' }
    );
    const sid = reg.studioId;
    const admCtx = { env, g: store, origin: 'https://nail.test', session: { sid, email: 'd1@studio.com' }, now: new Date('2030-01-07T12:00:00Z') };

    // OAuth intent=calendar sobre D1
    const { token: calStartTok } = await cal.adminGetCalendarConnectToken(admCtx);
    const startRes = await handleOAuthStart(new Request(`https://nail.test/api/oauth/start?intent=calendar&t=${encodeURIComponent(calStartTok)}`), env);
    expect(startRes.status).toBe(302);
    const state = new URL(startRes.headers.get('Location')).searchParams.get('state');
    const cookie = (startRes.headers.get('Set-Cookie') || '').split(';')[0];
    const cbRes = await handleOAuthCallback(
      new Request(`https://nail.test/api/oauth/callback?code=ok&state=${encodeURIComponent(state)}`, { headers: { Cookie: cookie } }),
      env, store
    );
    expect(cbRes.headers.get('Location')).toBe('https://nail.test/App_Manicure.html#gcal=connected');

    // adminTestGcal + listCalendarEvents + syncCalendar CREATE/UPDATE/DELETE
    expect(await cal.adminTestGcal(admCtx)).toEqual({ success: true });
    const evs = await listCalendarEvents(admCtx, '2030-01-07');
    expect(evs).toHaveLength(1);
    expect(evs[0].horaInicio).toBe('14:00');

    const created = await syncCalendar(admCtx, 'CREATE', { id: 'AG-1', data: '2030-01-07', horaInicio: '23:00', horaFim: '24:00' });
    expect(created.eventId).toMatch(/^fake-event-/);
    // Verifica rollover 24:00 -> dia seguinte 00:00:00
    const postEv = fake.calls.filter((c) => c.method === 'POST' && c.path.includes('/calendar/')).pop();
    expect(postEv.body.end.dateTime).toBe('2030-01-08T00:00:00');

    expect(await syncCalendar(admCtx, 'UPDATE', { id: 'AG-1', data: '2030-01-07', horaInicio: '10:00', horaFim: '11:00' }, created.eventId)).toEqual({ eventId: created.eventId });
    expect(await syncCalendar(admCtx, 'DELETE', null, created.eventId)).toEqual({});

    // Desconecta
    expect(await cal.adminDisconnectGcal(admCtx)).toEqual({ success: true });
    expect(await cal.adminGetGcalStatus(admCtx)).toMatchObject({ connected: false, mode: '' });
  });
});

describe('Auditoria Calendar/OAuth/Google edge cases', () => {
  beforeEach(() => {
    resetGoogleTokenCache();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  it('adminTestGcal sinaliza revoked:true quando GCAL_REFRESH_TOKEN foi revogado e trata 23:55 sem evento de 0 min', async () => {
    const fake = createFakeGoogle({
      'st-1': {
        Configuracoes: [
          ['Chave', 'Valor', 'Descricao'],
          ['GCAL_REFRESH_TOKEN', 'REVOKED_SECRET', ''],
          ['SINCRONIZAR_AGENDA', 'SIM', ''],
        ],
      },
    });
    const env = { GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'csec', GOOGLE_REFRESH_TOKEN: 'rt' };
    const g = createGoogle(env, fake.fetch);

    // 23:55 em São Paulo = 02:55 UTC do dia seguinte
    const lateCtx = { env, g, origin: 'https://w', session: { sid: 'st-1', email: 'a@x.com' }, now: new Date('2030-01-08T02:55:00Z') };
    expect(await cal.adminTestGcal(lateCtx)).toEqual({ success: true });
    const postCall = fake.calls.find((c) => c.method === 'POST' && c.path.includes('/calendar/'));
    expect(postCall.body.start.dateTime).toBe('2030-01-07T23:29:00');
    expect(postCall.body.end.dateTime).toBe('2030-01-07T23:59:00');

    // Simula token revogado (HTTP 400 invalid_grant no /token)
    const gRevoked = createGoogle(env, async (url, init) => {
      if (String(url).includes('/token')) {
        return new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 });
      }
      return fake.fetch(url, init);
    });
    const revRes = await cal.adminTestGcal({ ...lateCtx, g: gRevoked });
    expect(revRes.success).toBe(false);
    expect(revRes.revoked).toBe(true);
    expect(revRes.error).toMatch(/revogada/i);
  });

  it('handleOAuthStart sem GOOGLE_CLIENT_ID redireciona com erro amigável e verifyIdToken bloqueia quando audience não configurado', async () => {
    const res = await handleOAuthStart(new Request('https://w.example/api/oauth/start?intent=login'), {});
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toContain('google_auth=error');

    const gNoAud = createGoogle({}, async () => new Response(JSON.stringify({
      aud: 'evil-client-id', email: 'a@x.com', email_verified: 'true', exp: String(Math.floor(Date.now() / 1000) + 3600),
    }), { status: 200 }));
    await expect(gNoAud.verifyIdToken('fake-id-token')).rejects.toThrow(AuthError);
  });
});

describe('Auditoria Public, Schedule, Admin, Auth & RPC', () => {
  const SID = 'st-audit';
  const MASTER = 'master-1';
  const MON = '2030-01-07';
  const PAST = '2029-12-31';
  const HEAD = ['ID', 'Data', 'HoraInicio', 'HoraFim', 'ClienteNome', 'ClienteWhatsApp', 'ServicoID', 'ServicoNome', 'Valor', 'MetodoPagamento', 'StatusPagamento', 'StatusReserva', 'CalendarEventID', 'CriadoEm'];

  async function setupEnv(extraCfg = []) {
    resetGoogleTokenCache();
    const fake = createFakeGoogle({
      [MASTER]: { Contas_Manicures: [['Email', 'P', 'S', 'SheetId'], ['ana@x.com', 'Ana', 'Studio Ana', SID]] },
      [SID]: {
        Configuracoes: [
          ['Chave', 'Valor', 'Descricao'],
          ['STUDIO_NOME', 'Studio Ana', ''],
          ['ADMIN_PIN_HASH', await hashPin('4321'), ''],
          ['HORARIO_INICIO', '09:00', ''],
          ['HORARIO_FIM', '17:00', ''],
          ['DIAS_ATENDIMENTO', '1,2,3,4,5', ''],
          ['INTERVALO_MINUTOS', '60', ''],
          ['PIX_CHAVE', 'ana@studio.com', ''],
          ['PIX_RECEBEDOR', 'Studio Ana', ''],
          ...extraCfg,
        ],
        Categorias: [['ID', 'Nome', 'Icone', 'Ordem', 'Ativo'], ['CAT-1', 'Alongamentos', '💅', '1', 'SIM']],
        Catalogo: [
          ['ID', 'Nome', 'Descricao', 'Preco', 'DuracaoMin', 'FotoUrl', 'Categoria', 'Ativo', 'FotosExtras'],
          ['S1', 'Gel', 'd', '99.99', '60', '', 'Alongamentos', 'SIM', ''],
          ['S_OFF', 'Pausado', 'd', '50', '60', '', 'Alongamentos', 'NAO', ''],
        ],
        Agendamentos: [
          HEAD,
          ['AG-DONE', MON, '09:00', '10:00', 'Bia', '5511997778888', 'S1', 'Gel', '99.99', 'NO_LOCAL', 'PAGO_NO_STUDIO', 'CONCLUIDO', 'GCAL-1', ''],
          ['AG-CANC', MON, '10:00', '11:00', 'Bia', '5511997778888', 'S1', 'Gel', '99.99', 'PIX_TOTAL', 'AGUARDANDO_VALIDACAO_PIX', 'CANCELADO', 'GCAL-2', ''],
          ['BLQ-1', MON, '11:00', '12:00', '🔒 BLOQUEIO', '', 'BLOQUEIO', 'Folga', '0', 'BLOQUEIO', 'BLOQUEADO', 'BLOQUEADO', 'GCAL-3', ''],
        ],
      },
    });
    const env = {
      GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'sec', GOOGLE_REFRESH_TOKEN: 'rt',
      SESSION_SECRET: 'secret-audit-test', MASTER_SPREADSHEET_ID: MASTER,
    };
    const g = createGoogle(env, fake.fetch);
    const now = new Date('2030-01-05T12:00:00Z');
    const pubCtx = { env, g, sid: SID, origin: 'https://w.example', waitUntil() {}, now };
    const admCtx = { env, g, origin: 'https://w.example', waitUntil() {}, session: { sid: SID, email: 'ana@x.com' }, now };
    return { fake, env, g, pubCtx, admCtx };
  }

  it('bloqueia agendamento em data passada, serviço pausado, Pix sem chave configurada e cancelamento de concluído', async () => {
    const { fake, pubCtx } = await setupEnv();

    // Data passada: todos os slots ficam PASSOU e createCustomerBooking falha
    const pastSlots = await pub.getAvailableSlotsForDate(pubCtx, PAST, 'S1');
    expect(pastSlots.length).toBeGreaterThan(0);
    expect(pastSlots.every((s) => !s.disponivel && s.motivo === 'PASSOU')).toBe(true);
    await expect(pub.createCustomerBooking(pubCtx, {
      data: PAST, horaInicio: '09:00', servicoId: 'S1', clienteNome: 'Lia', clienteWhatsApp: '11988887777', metodoPagamento: 'NO_LOCAL',
    })).rejects.toThrow(/indisponível/i);

    // Serviço pausado não pode ser agendado
    await expect(pub.createCustomerBooking(pubCtx, {
      data: MON, horaInicio: '13:00', servicoId: 'S_OFF', clienteNome: 'Lia', clienteWhatsApp: '11988887777', metodoPagamento: 'NO_LOCAL',
    })).rejects.toThrow(/indisponível/i);

    // NO_LOCAL retorna pixCopiaECola vazio; PIX_SINAL_50 arredonda centavos
    const noLocal = await pub.createCustomerBooking(pubCtx, {
      data: MON, horaInicio: '13:00', servicoId: 'S1', clienteNome: 'Lia', clienteWhatsApp: '11988887777', metodoPagamento: 'NO_LOCAL',
    });
    expect(noLocal.reserva.pixCopiaECola).toBe('');

    const pix50 = await pub.createCustomerBooking(pubCtx, {
      data: MON, horaInicio: '14:00', servicoId: 'S1', clienteNome: 'Lia', clienteWhatsApp: '11988887777', metodoPagamento: 'PIX_SINAL_50',
    });
    expect(pix50.reserva.valorCobradoAgora).toBe(50);
    expect(pix50.reserva.pixCopiaECola).toContain('540550.00');

    // Cancelar reserva já CONCLUIDO é bloqueado
    await expect(pub.cancelCustomerBooking(pubCtx, 'AG-DONE', '11997778888')).rejects.toThrow(/concluído/i);

    // Studio sem PIX_CHAVE rejeita pagamento PIX
    const pixRow = fake.db[SID].Configuracoes.find((r) => r[0] === 'PIX_CHAVE');
    pixRow[1] = '';
    await expect(pub.createCustomerBooking(pubCtx, {
      data: MON, horaInicio: '15:00', servicoId: 'S1', clienteNome: 'Lia', clienteWhatsApp: '11988887777', metodoPagamento: 'PIX_TOTAL',
    })).rejects.toThrow(/chave Pix/i);
  });

  it('adminSaveSettings preserva campos omitidos, adminUpdateBookingStatus valida estados e manual booking valida limites', async () => {
    const { fake, admCtx } = await setupEnv();

    // Atualização parcial preserva PIX_CHAVE e PIX_RECEBEDOR
    await adm.adminSaveSettings(admCtx, { nome: 'Studio Renomeado' });
    const cfg = Object.fromEntries(fake.db[SID].Configuracoes.slice(1).map((r) => [r[0], r[1]]));
    expect(cfg.STUDIO_NOME).toBe('Studio Renomeado');
    expect(cfg.PIX_CHAVE).toBe('ana@studio.com');
    expect(cfg.PIX_RECEBEDOR).toBe('Studio Ana');

    // Ação desconhecida ou alterar cancelado/bloqueado
    await expect(adm.adminUpdateBookingStatus(admCtx, 'AG-DONE', 'INVALIDA')).rejects.toThrow(UserError);
    await expect(adm.adminUpdateBookingStatus(admCtx, 'AG-CANC', 'VALIDAR_PIX')).rejects.toThrow(UserError);
    await expect(adm.adminUpdateBookingStatus(admCtx, 'BLQ-1', 'CONCLUIR_ATENDIMENTO')).rejects.toThrow(UserError);
    // Cancelar um BLOQUEIO continua permitido (para liberar o horário)
    await adm.adminUpdateBookingStatus(admCtx, 'BLQ-1', 'CANCELAR_RESERVA');
    expect(fake.db[SID].Agendamentos[3][11]).toBe('CANCELADO');

    // Manual booking: rejeita cliente vazio, valor negativo e fim > 24:00
    await expect(adm.adminCreateManualBookingOrBlock(admCtx, {
      tipo: 'RESERVA', data: MON, horaInicio: '14:00', duracaoMin: 60, clienteNome: '   ',
    })).rejects.toThrow(/nome/i);
    await expect(adm.adminCreateManualBookingOrBlock(admCtx, {
      tipo: 'RESERVA', data: MON, horaInicio: '23:30', duracaoMin: 60, clienteNome: 'Ana',
    })).rejects.toThrow(/fim do dia/i);
    await expect(adm.adminCreateManualBookingOrBlock(admCtx, {
      tipo: 'RESERVA', data: MON, horaInicio: '14:00', duracaoMin: 60, clienteNome: 'Ana', valor: -10,
    })).rejects.toThrow(/Valor/i);

    // adminToggleServiceActive com ID inexistente não apaga nem reescreve o catálogo
    const beforePuts = fake.calls.filter((c) => c.method === 'PUT' && c.path.includes('Catalogo')).length;
    await adm.adminToggleServiceActive(admCtx, 'NAO_EXISTE');
    const afterPuts = fake.calls.filter((c) => c.method === 'PUT' && c.path.includes('Catalogo')).length;
    expect(afterPuts).toBe(beforePuts);
  });

  it('auth/rpc/util: PIN vazio rejeitado, token studio sem sid retorna 401 e utilitários normalizam bordas', async () => {
    const { env, g } = await setupEnv();
    await expect(authHandlers.authenticateAdmin({ env, g }, { loginId: 'ana@x.com', pin: '' })).rejects.toThrow(/PIN/);

    const badStudioToken = await signToken({ kind: 'studio', email: 'ana@x.com' }, env.SESSION_SECRET, 3600);
    const res = await handleRpc(new Request('https://w.example/api/rpc', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${badStudioToken}` },
      body: JSON.stringify({ fn: 'checkAuthStatus' }),
    }), env, g);
    expect(res.status).toBe(401);

    expect(normalizeBrPhone('55011998887777')).toBe('11998887777');
    expect(fromMin(-10)).toBe('00:00');
  });
});
