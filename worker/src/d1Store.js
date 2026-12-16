// Adaptador de armazenamento Cloudflare D1 (SQLite serverless) — substitui 100% o Google Sheets.
// Mantém a mesma interface de abas/linhas usada pelos handlers, com transações em lote e lock atômico.

const MASTER_SID = '__MASTER__';

function normSid(sid, env) {
  if (!sid || sid === MASTER_SID || (env && env.MASTER_SPREADSHEET_ID && sid === env.MASTER_SPREADSHEET_ID)) {
    return MASTER_SID;
  }
  return String(sid).trim();
}

function colLettersToIndex(letters) {
  let n = 0;
  const s = String(letters || 'A').toUpperCase();
  for (let i = 0; i < s.length; i++) {
    n = n * 26 + (s.charCodeAt(i) - 64);
  }
  return Math.max(0, n - 1);
}

export function parseRangeA1(rangeA1) {
  const raw = String(rangeA1 || '');
  const bang = raw.indexOf('!');
  if (bang < 0) throw new Error(`Intervalo A1 inválido: ${raw}`);
  const tab = raw.slice(0, bang).replace(/^'|'$/g, '').trim();
  const ref = raw.slice(bang + 1).trim();
  const [startPart, endPart] = ref.split(':');
  const parseCell = (part) => {
    const m = /^([A-Za-z]+)(\d*)$/.exec(String(part || '').trim());
    if (!m) return { col: 0, row: null };
    return { col: colLettersToIndex(m[1]), row: m[2] ? parseInt(m[2], 10) : null };
  };
  const start = parseCell(startPart);
  const end = endPart ? parseCell(endPart) : start;
  return {
    tab,
    colStart: start.col,
    rowStart: start.row || 1,
    colEnd: end.col,
    rowEnd: end.row,
  };
}

function toStrRow(row) {
  // Emula o comportamento USER_ENTERED do Sheets: SQLite não executa fórmulas e não deve
  // manter o apóstrofo de escape adicionado por sanitizeCell antes de =, +, -, @, \t ou \r.
  return (Array.isArray(row) ? row : []).map((c) => {
    if (c == null) return '';
    return String(c).replace(/^'(?=[=+\-@\t\r])/, '');
  });
}

function parseCellsJson(json) {
  try {
    const parsed = JSON.parse(json);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function randomStudioId() {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return 'st_' + [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function createD1Store(db, env, googleFallback = null) {
  async function readTab(sid, tab) {
    const k = normSid(sid, env);
    const res = await db
      .prepare('SELECT row_index, cells_json FROM tab_rows WHERE studio_id = ? AND tab_name = ? ORDER BY row_index ASC')
      .bind(k, tab)
      .all();
    const rows = res.results || [];
    if (!rows.length) return [];
    const maxRow = Math.max(0, Number(rows[rows.length - 1].row_index) || 0);
    if (maxRow === 0) return [];
    const out = Array.from({ length: maxRow }, () => []);
    for (const r of rows) {
      const idx = Number(r.row_index);
      if (idx >= 1 && idx <= maxRow) {
        out[idx - 1] = parseCellsJson(r.cells_json);
      }
    }
    return out;
  }

  async function readRange(sid, rangeA1) {
    const { tab, colStart, rowStart, colEnd, rowEnd } = parseRangeA1(rangeA1);
    const k = normSid(sid, env);
    const stmt = rowEnd
      ? db
          .prepare(
            'SELECT row_index, cells_json FROM tab_rows WHERE studio_id = ? AND tab_name = ? AND row_index >= ? AND row_index <= ? ORDER BY row_index ASC'
          )
          .bind(k, tab, rowStart, rowEnd)
      : db
          .prepare(
            'SELECT row_index, cells_json FROM tab_rows WHERE studio_id = ? AND tab_name = ? AND row_index >= ? ORDER BY row_index ASC'
          )
          .bind(k, tab, rowStart);
    const res = await stmt.all();
    const rows = res.results || [];
    if (!rows.length) return [];
    const lastRow = Number(rows[rows.length - 1].row_index);
    const byIdx = new Map();
    for (const r of rows) {
      byIdx.set(Number(r.row_index), parseCellsJson(r.cells_json));
    }
    const out = [];
    for (let idx = rowStart; idx <= lastRow; idx++) {
      const cells = byIdx.get(idx) || [];
      const slice = [];
      for (let c = colStart; c <= colEnd; c++) {
        slice.push(cells[c] == null ? '' : String(cells[c]));
      }
      out.push(slice);
    }
    return out;
  }

  async function writeTab(sid, tab, rows) {
    const k = normSid(sid, env);
    const safeRows = Array.isArray(rows) ? rows : [];
    const stmts = [
      db.prepare('DELETE FROM tab_rows WHERE studio_id = ? AND tab_name = ?').bind(k, tab),
    ];
    for (let i = 0; i < safeRows.length; i++) {
      const cells = toStrRow(safeRows[i]);
      stmts.push(
        db
          .prepare('INSERT INTO tab_rows (studio_id, tab_name, row_index, cells_json) VALUES (?, ?, ?, ?)')
          .bind(k, tab, i + 1, JSON.stringify(cells))
      );
    }
    if (k === MASTER_SID && tab === 'Contas_Manicures') {
      stmts.push(db.prepare('DELETE FROM studios'));
      for (let i = 1; i < safeRows.length; i++) {
        const cells = toStrRow(safeRows[i]);
        if (cells[0] && cells[3]) {
          stmts.push(
            db
              .prepare(
                'INSERT OR REPLACE INTO studios (id, email, profissional, nome, created_at) VALUES (?, ?, ?, ?, ?)'
              )
              .bind(cells[3], cells[0].trim().toLowerCase(), cells[1] || '', cells[2] || '', cells[8] || new Date().toISOString())
          );
        }
      }
    }
    await db.batch(stmts);
  }

  async function ensureTab(sid, tab, headerRow = null) {
    const k = normSid(sid, env);
    const existing = await db
      .prepare('SELECT 1 FROM tab_rows WHERE studio_id = ? AND tab_name = ? LIMIT 1')
      .bind(k, tab)
      .first();
    if (existing) return;
    if (headerRow && Array.isArray(headerRow) && headerRow.length) {
      await db
        .prepare('INSERT OR IGNORE INTO tab_rows (studio_id, tab_name, row_index, cells_json) VALUES (?, ?, 1, ?)')
        .bind(k, tab, JSON.stringify(toStrRow(headerRow)))
        .run();
    }
  }

  async function updateRange(sid, rangeA1, rows) {
    const { tab, colStart, rowStart } = parseRangeA1(rangeA1);
    const k = normSid(sid, env);
    if (!rows.length) return;
    const rowEnd = rowStart + rows.length - 1;
    const existingRes = await db
      .prepare(
        'SELECT row_index, cells_json FROM tab_rows WHERE studio_id = ? AND tab_name = ? AND row_index >= ? AND row_index <= ?'
      )
      .bind(k, tab, rowStart, rowEnd)
      .all();
    const byIdx = new Map();
    for (const r of existingRes.results || []) {
      byIdx.set(Number(r.row_index), parseCellsJson(r.cells_json));
    }
    const stmts = [];
    for (let i = 0; i < rows.length; i++) {
      const rIdx = rowStart + i;
      const cur = Array.isArray(byIdx.get(rIdx)) ? [...byIdx.get(rIdx)] : [];
      const patch = toStrRow(rows[i]);
      for (let c = 0; c < patch.length; c++) {
        while (cur.length < colStart + c) cur.push('');
        cur[colStart + c] = patch[c];
      }
      stmts.push(
        db
          .prepare('INSERT OR REPLACE INTO tab_rows (studio_id, tab_name, row_index, cells_json) VALUES (?, ?, ?, ?)')
          .bind(k, tab, rIdx, JSON.stringify(cur))
      );
    }
    await db.batch(stmts);
  }

  async function appendRow(sid, tab, row) {
    const k = normSid(sid, env);
    const cells = toStrRow(row);
    // Garante cabeçalho da tabela mestre Contas_Manicures no primeiro uso
    if (k === MASTER_SID && tab === 'Contas_Manicures') {
      await ensureTab(MASTER_SID, 'Contas_Manicures', [
        'Email', 'Profissional', 'Studio', 'SpreadsheetID', 'PlanilhaURL',
        'LinkCliente', 'PinHash', 'RecHash', 'CriadoEm',
      ]);
    }
    await db
      .prepare(
        'INSERT INTO tab_rows (studio_id, tab_name, row_index, cells_json) VALUES (?, ?, COALESCE((SELECT MAX(row_index) FROM tab_rows WHERE studio_id = ? AND tab_name = ?), 0) + 1, ?)'
      )
      .bind(k, tab, k, tab, JSON.stringify(cells))
      .run();

    if (k === MASTER_SID && tab === 'Contas_Manicures' && cells[0] && cells[3]) {
      await db
        .prepare(
          'INSERT OR REPLACE INTO studios (id, email, profissional, nome, created_at) VALUES (?, ?, ?, ?, ?)'
        )
        .bind(cells[3], cells[0].trim().toLowerCase(), cells[1] || '', cells[2] || '', cells[8] || new Date().toISOString())
        .run();
    }
  }

  async function createSpreadsheet() {
    return randomStudioId();
  }

  async function shareWithOwner() {
    return 'CLOUD_D1';
  }

  async function acquireSlotLock(lockKey, ttlMs = 15000) {
    const now = Date.now();
    const results = await db.batch([
      db.prepare('DELETE FROM slot_locks WHERE expires_at <= ?').bind(now),
      db.prepare('INSERT OR IGNORE INTO slot_locks (lock_key, expires_at) VALUES (?, ?)').bind(lockKey, now + ttlMs),
    ]);
    const res = results && results[1];
    return Boolean(res && res.meta && res.meta.changes > 0);
  }

  async function releaseSlotLock(lockKey) {
    try {
      await db.prepare('DELETE FROM slot_locks WHERE lock_key = ?').bind(lockKey).run();
    } catch {}
  }

  // Encaminha todos os métodos opcionais de Google OAuth / Agenda / Webhook do googleFallback
  // e sobrescreve somente a camada de persistência (abas/linhas/locks) com Cloudflare D1.
  return {
    ...(googleFallback || {}),
    isD1: true,
    readTab,
    readRange,
    writeTab,
    ensureTab,
    updateRange,
    appendRow,
    createSpreadsheet,
    shareWithOwner,
    acquireSlotLock,
    releaseSlotLock,
  };
}
