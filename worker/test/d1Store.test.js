import { describe, it, expect } from 'vitest';
import { createD1Store, parseRangeA1 } from '../src/d1Store.js';
import { createGoogle } from '../src/google.js';
import { handleRpc } from '../src/rpc.js';

function makeFakeD1() {
  const tabRows = new Map(); // key: `${sid}|${tab}|${row}` -> cells_json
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
    _studios: studios,
  };
}

describe('Cloudflare D1 store & cadastro direto sem planilha', () => {
  it('parseRangeA1 interpreta intervalos de células e colunas', () => {
    expect(parseRangeA1('Agendamentos!A5')).toEqual({ tab: 'Agendamentos', colStart: 0, rowStart: 5, colEnd: 0, rowEnd: 5 });
    expect(parseRangeA1('Agendamentos!K5:L5')).toEqual({ tab: 'Agendamentos', colStart: 10, rowStart: 5, colEnd: 11, rowEnd: 5 });
  });

  it('cadastra studio direto no D1 (sem Google), faz login por PIN, configura horários e bloqueia duplicado', async () => {
    const db = makeFakeD1();
    const env = { SESSION_SECRET: 'segredo-teste-d1-32-bytes-minimo-ok', MASTER_SPREADSHEET_ID: '__MASTER__' };
    const store = createD1Store(db, env);
    const execCtx = { waitUntil() {} };

    const rpcCall = async (fn, args = [], opts = {}) => {
      const headers = { 'Content-Type': 'application/json' };
      if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
      const req = new Request('https://nail.test/api/rpc', {
        method: 'POST',
        headers,
        body: JSON.stringify({ fn, args, sid: opts.sid }),
      });
      const res = await handleRpc(req, env, store, execCtx);
      return { status: res.status, body: await res.json() };
    };

    // 1. Capabilities sem Google OAuth
    const caps = await rpcCall('getAuthCapabilities');
    expect(caps.status).toBe(200);
    expect(caps.body.data).toEqual({ directSignup: true, googleOAuth: false, storage: 'd1' });

    // 2. Cadastro direto sem Google
    const reg = await rpcCall('registerStudioDirect', [{
      email: 'ana@studio.com',
      studioNome: 'Studio Ana Nails',
      profissionalNome: 'Ana Paula',
      whatsapp: '11999887766',
      pin: '2580',
    }]);
    expect(reg.status).toBe(200);
    expect(reg.body.ok).toBe(true);
    expect(reg.body.data.storage).toBe('d1');
    expect(reg.body.data.spreadsheetId).toMatch(/^st_[a-f0-9]{12}$/);
    const { token, spreadsheetId: sid } = reg.body.data;

    // 3. Duplicado rejeitado
    const dup = await rpcCall('registerStudioDirect', [{
      email: 'ana@studio.com',
      studioNome: 'Outro',
      profissionalNome: 'Ana',
      whatsapp: '11999887766',
      pin: '2580',
    }]);
    expect(dup.status).toBe(400);

    // 4. Login por PIN funciona direto no D1
    const login = await rpcCall('authenticateAdmin', [{ loginId: 'ana@studio.com', pin: '2580' }]);
    expect(login.status).toBe(200);
    expect(login.body.data.spreadsheetId).toBe(sid);

    // 5. Painel + página pública funcionam no D1
    const dash = await rpcCall('getAdminDashboardData', [], { token });
    expect(dash.status).toBe(200);
    expect(dash.body.data.studio.nome).toBe('Studio Ana Nails');
    expect(dash.body.data.catalogo.length).toBeGreaterThan(0);

    const pub = await rpcCall('getPublicBootstrapData', [], { sid });
    expect(pub.status).toBe(200);
    expect(pub.body.data.studio.nome).toBe('Studio Ana Nails');

    // 6. Lock atômico impede colisão simultânea
    expect(await store.acquireSlotLock('lock-1', 10000)).toBe(true);
    expect(await store.acquireSlotLock('lock-1', 10000)).toBe(false);
    await store.releaseSlotLock('lock-1');
    expect(await store.acquireSlotLock('lock-1', 10000)).toBe(true);
  });

  it('encaminha todos os métodos OAuth e Google Agenda do createGoogle sobre D1', () => {
    const db = makeFakeD1();
    const env = { SESSION_SECRET: 'segredo-teste-d1-32-bytes-minimo-ok', GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'csec' };
    const store = createD1Store(db, env, createGoogle(env));
    for (const method of [
      'exchangeCode',
      'userEmail',
      'verifyIdToken',
      'calendarAccessToken',
      'createCalendarEvent',
      'updateCalendarEvent',
      'deleteCalendarEvent',
      'listCalendarEvents',
      'postWebhook',
    ]) {
      expect(typeof store[method]).toBe('function');
    }
    expect(store.isD1).toBe(true);
  });
});
