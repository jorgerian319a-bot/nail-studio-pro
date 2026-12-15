import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createFakeGoogle } from './fakeGoogle.js';
import { createGoogle, resetGoogleTokenCache } from '../src/google.js';
import { createWorker } from '../src/index.js';
import { signToken, verifyToken } from '../src/session.js';
import { adminHandlers as adm } from '../src/handlers/admin.js';
import { publicHandlers as pub } from '../src/handlers/public.js';
import { syncCalendar, listCalendarEvents } from '../src/calendar.js';
import { hashPin } from '../src/util.js';
import { UserError } from '../src/errors.js';

const SID = 'studio-1';
const MASTER = 'master-1';
const SECRET = 'test-secret';
const ORIGIN = 'https://w.example';
const MON = '2030-01-07';
const HEAD = ['ID', 'Data', 'HoraInicio', 'HoraFim', 'ClienteNome', 'ClienteWhatsApp', 'ServicoID', 'ServicoNome', 'Valor', 'MetodoPagamento', 'StatusPagamento', 'StatusReserva', 'CalendarEventID', 'CriadoEm'];

function fakeR2() {
  const store = new Map();
  return {
    store,
    async put(key, body, opts) {
      store.set(key, { body, httpMetadata: opts && opts.httpMetadata });
    },
    async get(key) {
      return store.get(key) || null;
    },
  };
}

function fakeKv() {
  const m = new Map();
  return {
    m,
    get: async (k) => m.get(k) ?? null,
    put: async (k, v) => { m.set(k, v); },
    delete: async (k) => { m.delete(k); },
  };
}

async function baseSeed(extraCfg = []) {
  return {
    [MASTER]: { Contas_Manicures: [['Email', 'P', 'S', 'SheetId'], ['ana@x.com', 'Ana', 'Studio Ana', SID]] },
    [SID]: {
      Configuracoes: [
        ['Chave', 'Valor', 'Descricao'],
        ['STUDIO_NOME', 'Studio Ana', ''],
        ['ADMIN_PIN_HASH', await hashPin('4321'), ''],
        ['GCAL_REFRESH_TOKEN', 'rt-cal', ''],
        ['SINCRONIZAR_AGENDA', 'SIM', ''],
        ['HORARIO_INICIO', '09:00', ''],
        ['HORARIO_FIM', '17:00', ''],
        ['DIAS_ATENDIMENTO', '1,2,3,4,5', ''],
        ['INTERVALO_MINUTOS', '60', ''],
        ...extraCfg,
      ],
      Categorias: [['ID', 'Nome', 'Icone', 'Ordem', 'Ativo'], ['CAT-1', 'Alongamentos', '💅', '1', 'SIM']],
      Catalogo: [
        ['ID', 'Nome', 'Descricao', 'Preco', 'DuracaoMin', 'FotoUrl', 'Categoria', 'Ativo', 'FotosExtras'],
        ['S1', 'Gel', 'd', '100', '60', '', 'Alongamentos', 'SIM', ''],
      ],
      Agendamentos: [
        HEAD,
        ['AG-PIX1', MON, '09:00', '10:00', 'Bia', '5511997778888', 'S1', 'Gel', '100', 'PIX_TOTAL', 'CLIENTE_INFORMOU_PIX', 'RESERVADO', 'ev1', ''],
        ['AG-PIX2', MON, '10:00', '11:00', 'Cla', '5511911112222', 'S1', 'Gel', '100', 'PIX_TOTAL', 'PIX_CONFIRMADO', 'CONFIRMADO', 'ev2', ''],
      ],
    },
  };
}

describe('correções críticas, segurança, R2 e login nativo', () => {
  beforeEach(() => resetGoogleTokenCache());

  it('google.js lê e grava mais de 500 linhas (!A:Z sem truncar na linha 500)', async () => {
    const rows = [HEAD];
    for (let i = 1; i <= 550; i++) {
      rows.push([`AG-${i}`, MON, '09:00', '10:00', `Cli ${i}`, '5511999990000', 'S1', 'Gel', '100', 'NO_LOCAL', 'PAGAR_NO_STUDIO', 'RESERVADO', `GCAL-${i}`, '']);
    }
    const fake = createFakeGoogle({ [SID]: { Agendamentos: rows } });
    const g = createGoogle({ GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'sec', GOOGLE_REFRESH_TOKEN: 'rt' }, fake.fetch);
    const read = await g.readTab(SID, 'Agendamentos');
    expect(read).toHaveLength(551);
    expect(read[550][0]).toBe('AG-550');
    expect(fake.calls.some((c) => c.path.includes('!A1:Z500'))).toBe(false);
    expect(fake.calls.some((c) => c.path.includes('!A:Z'))).toBe(true);
  });

  it('rpc.js exige Content-Type application/json (anti-CSRF no-cors)', async () => {
    const fake = createFakeGoogle(await baseSeed());
    const worker = createWorker({ fetchImpl: fake.fetch });
    const env = {
      GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'sec', GOOGLE_REFRESH_TOKEN: 'rt',
      SESSION_SECRET: SECRET, MASTER_SPREADSHEET_ID: MASTER,
      ASSETS: { fetch: async () => new Response('ok') },
    };
    const res = await worker.fetch(new Request(`${ORIGIN}/api/rpc`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({ fn: 'getPublicBootstrapData', sid: SID }),
    }), env, { waitUntil() {} });
    expect(res.status).toBe(415);
    expect((await res.json()).ok).toBe(false);
  });

  it('TOKEN_VERSION revoga sessões antigas após adminLogoutAllDevices e adminSetPin', async () => {
    const fake = createFakeGoogle(await baseSeed());
    const worker = createWorker({ fetchImpl: fake.fetch });
    const env = {
      GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'sec', GOOGLE_REFRESH_TOKEN: 'rt',
      SESSION_SECRET: SECRET, MASTER_SPREADSHEET_ID: MASTER, RATE_LIMIT: fakeKv(),
      ASSETS: { fetch: async () => new Response('ok') },
    };
    const callRpc = (body, token) => worker.fetch(new Request(`${ORIGIN}/api/rpc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    }), env, { waitUntil() {} });

    // Login inicial (tv=0)
    const login = await (await callRpc({ fn: 'authenticateAdmin', args: [{ loginId: 'ana@x.com', pin: '4321' }] })).json();
    const oldToken = login.data.token;
    expect((await callRpc({ fn: 'checkAuthStatus' }, oldToken)).status).toBe(200);

    // Sair de todos os dispositivos -> incrementa TOKEN_VERSION e devolve novo token válido
    const outRes = await callRpc({ fn: 'adminLogoutAllDevices' }, oldToken);
    expect(outRes.status).toBe(200);
    const outJson = await outRes.json();
    expect(outJson.data.tokenVersion).toBe(1);
    const newToken = outJson.data.token;

    // Token antigo é rejeitado com 401; novo funciona com 200
    expect((await callRpc({ fn: 'checkAuthStatus' }, oldToken)).status).toBe(401);
    expect((await callRpc({ fn: 'checkAuthStatus' }, newToken)).status).toBe(200);

    // Trocar PIN também incrementa TOKEN_VERSION (para 2) e revoga newToken
    const pinRes = await (await callRpc({ fn: 'adminSetPin', args: [{ novoPin: '9876' }] }, newToken)).json();
    expect(pinRes.data.tokenVersion).toBe(2);
    expect((await callRpc({ fn: 'checkAuthStatus' }, newToken)).status).toBe(401);
    expect((await callRpc({ fn: 'checkAuthStatus' }, pinRes.data.token)).status).toBe(200);
  });

  it('adminSaveSettings usa upsertConfig (preserva chaves extras), valida inputs e CONCLUIR_ATENDIMENTO preserva Pix', async () => {
    const fake = createFakeGoogle(await baseSeed([
      ['HORARIOS_SEMANA', '{"1":{"ativo":true,"inicio":"08:00","fim":"17:00","pausaInicio":"","pausaFim":"","horarios":[]}}', ''],
      ['TOKEN_VERSION', '3', ''],
      ['CHAVE_EXTRA', 'VALOR_EXTRA', ''],
    ]));
    const g = createGoogle({ GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'sec', GOOGLE_REFRESH_TOKEN: 'rt' }, fake.fetch);
    const ctx = { env: {}, g, origin: ORIGIN, waitUntil() {}, session: { sid: SID, email: 'ana@x.com' } };

    await adm.adminSaveSettings(ctx, { nome: 'Atualizado', whatsapp: '11988887777', intervaloMinutos: 30 });
    const cfg = Object.fromEntries(fake.db[SID].Configuracoes.slice(1).map((r) => [r[0], r[1]]));
    expect(cfg.HORARIOS_SEMANA).toContain('08:00');
    expect(cfg.TOKEN_VERSION).toBe('3');
    expect(cfg.CHAVE_EXTRA).toBe('VALOR_EXTRA');
    expect(cfg.INTERVALO_MINUTOS).toBe('30');

    // Validações de erro
    await expect(adm.adminSaveSettings(ctx, { intervaloMinutos: -10 })).rejects.toThrow(UserError);
    await expect(adm.adminSaveSettings(ctx, { intervaloMinutos: 0 })).rejects.toThrow(UserError);
    await expect(adm.adminSaveSettings(ctx, { horarioInicio: '19:00', horarioFim: '09:00' })).rejects.toThrow(UserError);

    // CONCLUIR_ATENDIMENTO preserva CLIENTE_INFORMOU_PIX e PIX_CONFIRMADO como PIX_CONFIRMADO
    await adm.adminUpdateBookingStatus(ctx, 'AG-PIX1', 'CONCLUIR_ATENDIMENTO');
    await adm.adminUpdateBookingStatus(ctx, 'AG-PIX2', 'CONCLUIR_ATENDIMENTO');
    expect(fake.db[SID].Agendamentos[1].slice(10, 12)).toEqual(['PIX_CONFIRMADO', 'CONCLUIDO']);
    expect(fake.db[SID].Agendamentos[2].slice(10, 12)).toEqual(['PIX_CONFIRMADO', 'CONCLUIDO']);
  });

  it('createCustomerBooking grava na planilha ANTES do Google Calendar (anti-TOCTOU) e atualiza CalendarEventID depois', async () => {
    const fake = createFakeGoogle(await baseSeed());
    const g = createGoogle({ GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'sec', GOOGLE_REFRESH_TOKEN: 'rt' }, fake.fetch);
    const ctx = {
      env: { MASTER_SPREADSHEET_ID: MASTER, RATE_LIMIT: fakeKv() },
      g, sid: SID, origin: ORIGIN, waitUntil() {}, now: new Date('2030-01-01T12:00:00Z'),
    };
    const res = await pub.createCustomerBooking(ctx, {
      data: MON, horaInicio: '13:00', servicoId: 'S1', clienteNome: 'Lia', clienteWhatsApp: '11977776666', metodoPagamento: 'NO_LOCAL',
    });
    expect(res.success).toBe(true);
    const appendIdx = fake.calls.findIndex((c) => c.path.endsWith(':append'));
    const calPostIdx = fake.calls.findIndex((c) => c.method === 'POST' && c.path === '/calendar/v3/calendars/primary/events');
    const colMPutIdx = fake.calls.findIndex((c) => c.method === 'PUT' && c.path.includes('Agendamentos!M'));
    expect(appendIdx).toBeGreaterThan(-1);
    expect(calPostIdx).toBeGreaterThan(appendIdx);
    expect(colMPutIdx).toBeGreaterThan(calPostIdx);
    const row = fake.db[SID].Agendamentos.find((r) => r[0] === res.reserva.id);
    expect(row[12]).toMatch(/^fake-event-/);
  });

  it('SINCRONIZAR_AGENDA=NAO desativa chamadas ao Google Calendar (sync e list)', async () => {
    const fake = createFakeGoogle(await baseSeed([['SINCRONIZAR_AGENDA', 'NAO', '']]), {
      calendarEvents: [{ id: 'e1', start: { dateTime: `${MON}T14:00:00-03:00` }, end: { dateTime: `${MON}T15:00:00-03:00` } }],
    });
    // Sobrescreve SINCRONIZAR_AGENDA para NAO
    const row = fake.db[SID].Configuracoes.find((r) => r[0] === 'SINCRONIZAR_AGENDA');
    row[1] = 'NAO';
    const g = createGoogle({ GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'sec', GOOGLE_REFRESH_TOKEN: 'rt' }, fake.fetch);
    const ctx = { env: {}, g, sid: SID, origin: ORIGIN };
    expect(await syncCalendar(ctx, 'CREATE', { id: 'x', data: MON, horaInicio: '14:00', horaFim: '15:00' })).toBeNull();
    expect(await listCalendarEvents(ctx, MON)).toEqual([]);
    expect(fake.calls.filter((c) => c.path.includes('/calendar/'))).toHaveLength(0);
  });

  it('adminUploadPhoto (R2 + fallback inline) e GET /api/photos/<sid>/<file> + fotosExtras em adminSaveService', async () => {
    const fake = createFakeGoogle(await baseSeed());
    const r2 = fakeR2();
    const env = {
      GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'sec', GOOGLE_REFRESH_TOKEN: 'rt',
      SESSION_SECRET: SECRET, MASTER_SPREADSHEET_ID: MASTER, PHOTOS: r2,
      ASSETS: { fetch: async () => new Response('asset') },
    };
    const worker = createWorker({ fetchImpl: fake.fetch });
    const g = createGoogle(env, fake.fetch);
    const ctx = { env, g, origin: ORIGIN, waitUntil() {}, session: { sid: SID, email: 'ana@x.com' } };

    const tinyJpg = 'data:image/jpeg;base64,' + Buffer.from('fake-jpeg-bytes').toString('base64');
    const up = await adm.adminUploadPhoto(ctx, { dataUrl: tinyJpg, filename: 'unha.jpg' });
    expect(up.storage).toBe('r2');
    expect(up.url).toMatch(/^\/api\/photos\/studio-1\/[a-zA-Z0-9_-]+\.jpg$/);

    // Servir foto via GET /api/photos/<sid>/<file>
    const getRes = await worker.fetch(new Request(`${ORIGIN}${up.url}`), env, { waitUntil() {} });
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get('Content-Type')).toBe('image/jpeg');
    expect(getRes.headers.get('Cache-Control')).toBe('public, max-age=31536000, immutable');
    expect(getRes.headers.get('X-Content-Type-Options')).toBe('nosniff');

    // Path inválido -> 404
    expect((await worker.fetch(new Request(`${ORIGIN}/api/photos/studio-1/evil.html`), env, { waitUntil() {} })).status).toBe(404);

    // Fallback inline sem R2 (<= 45 KB ok, > 45 KB erro claro)
    const noR2Ctx = { ...ctx, env: { ...env, PHOTOS: undefined } };
    const inlineRes = await adm.adminUploadPhoto(noR2Ctx, { dataUrl: tinyJpg });
    expect(inlineRes).toEqual({ url: tinyJpg, storage: 'inline' });
    const bigJpg = 'data:image/jpeg;base64,' + Buffer.alloc(40_000, 1).toString('base64'); // ~53KB dataUrl
    await expect(adm.adminUploadPhoto(noR2Ctx, { dataUrl: bigJpg })).rejects.toThrow(/R2/);

    // MIME inválido e > 2.5 MB
    await expect(adm.adminUploadPhoto(ctx, { dataUrl: 'data:image/svg+xml;base64,PHN2Zz4=' })).rejects.toThrow(UserError);

    // adminSaveService com fotosExtras (até 7) e bloqueio de URL perigosa / excesso
    const dash = await adm.adminSaveService(ctx, {
      id: 'S1', nome: 'Gel', preco: 120, duracaoMin: 90,
      fotoUrl: up.url,
      fotosExtras: ['https://cdn.example/a.jpg', up.url],
      categoria: 'Alongamentos',
    });
    const srv = dash.catalogo.find((x) => x.id === 'S1');
    expect(srv.fotoUrl).toBe(up.url);
    expect(srv.fotosExtras).toEqual(['https://cdn.example/a.jpg', up.url]);

    await expect(adm.adminSaveService(ctx, { nome: 'X', fotoUrl: 'javascript:alert(1)' })).rejects.toThrow(UserError);
    await expect(adm.adminSaveService(ctx, {
      nome: 'X', fotosExtras: Array.from({ length: 8 }, (_, i) => `https://cdn.example/${i}.jpg`),
    })).rejects.toThrow(/7 fotos extras/);
  });

  it('authGoogleNative autentica conta existente e emite pendingToken para conta nova (rejeitando tokens inválidos)', async () => {
    const fake = createFakeGoogle(await baseSeed([['TOKEN_VERSION', '2', '']]), {
      tokeninfo: (tok) => {
        if (tok === 'tok-ana') return { aud: 'cid', email: 'ANA@x.com', email_verified: 'true', name: 'Ana', exp: String(Math.floor(Date.now() / 1000) + 3600), iss: 'https://accounts.google.com' };
        if (tok === 'tok-nova') return { aud: 'cid', email: 'nova@x.com', email_verified: true, name: 'Nova', exp: String(Math.floor(Date.now() / 1000) + 3600) };
        if (tok === 'tok-wrong-aud') return { aud: 'other-app', email: 'ana@x.com', email_verified: 'true', exp: String(Math.floor(Date.now() / 1000) + 3600) };
        if (tok === 'tok-unverified') return { aud: 'cid', email: 'ana@x.com', email_verified: 'false', exp: String(Math.floor(Date.now() / 1000) + 3600) };
        return null;
      },
    });
    const worker = createWorker({ fetchImpl: fake.fetch });
    const env = {
      GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'sec', GOOGLE_REFRESH_TOKEN: 'rt',
      SESSION_SECRET: SECRET, MASTER_SPREADSHEET_ID: MASTER,
      ASSETS: { fetch: async () => new Response('ok') },
    };
    const callRpc = (body) => worker.fetch(new Request(`${ORIGIN}/api/rpc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }), env, { waitUntil() {} });

    const r1 = await callRpc({ fn: 'authGoogleNative', args: [{ idToken: 'tok-ana' }] });
    expect(r1.status).toBe(200);
    const j1 = await r1.json();
    expect(j1.data).toMatchObject({ status: 'authenticated', studioId: SID, email: 'ana@x.com', nomeStudio: 'Studio Ana' });
    const p1 = await verifyToken(j1.data.token, SECRET);
    expect(p1).toMatchObject({ kind: 'studio', sid: SID, email: 'ana@x.com', tv: 2 });

    const r2 = await callRpc({ fn: 'authGoogleNative', args: [{ idToken: 'tok-nova' }] });
    expect(r2.status).toBe(200);
    const j2 = await r2.json();
    expect(j2.data).toMatchObject({ status: 'pending', email: 'nova@x.com', name: 'Nova' });
    const p2 = await verifyToken(j2.data.pendingToken, SECRET);
    expect(p2).toMatchObject({ kind: 'pending', email: 'nova@x.com', name: 'Nova' });

    expect((await callRpc({ fn: 'authGoogleNative', args: [{ idToken: 'tok-wrong-aud' }] })).status).toBe(401);
    expect((await callRpc({ fn: 'authGoogleNative', args: [{ idToken: 'tok-unverified' }] })).status).toBe(400);
    expect((await callRpc({ fn: 'authGoogleNative', args: [{ idToken: 'invalid' }] })).status).toBe(401);
  });
});
