// Leitura do studio (Configuracoes, Categorias, Catalogo, Agendamentos) e validação de sid.
import { UserError } from './errors.js';
import { parseWeeklySchedule, clampStep } from './schedule.js';

export const DEFAULT_CATEGORIAS = [
  { id: 'CAT-01', nome: 'Alongamentos', icone: '💅', ordem: 1, ativo: true },
  { id: 'CAT-02', nome: 'Manicure & Pedicure', icone: '✨', ordem: 2, ativo: true },
  { id: 'CAT-03', nome: 'Blindagem & Banho de Gel', icone: '💎', ordem: 3, ativo: true },
  { id: 'CAT-04', nome: 'Nail Art & Decoradas', icone: '🎨', ordem: 4, ativo: true },
  { id: 'CAT-05', nome: 'Spa dos Pés & Mãos', icone: '🌸', ordem: 5, ativo: true },
];

export async function loadStudio(g, sid, origin = '') {
  const cfgRows = await g.readTab(sid, 'Configuracoes');
  const cfgMap = {};
  for (let i = 1; i < cfgRows.length; i++) {
    if (cfgRows[i] && cfgRows[i][0]) cfgMap[String(cfgRows[i][0]).trim()] = cfgRows[i][1] || '';
  }
  const studio = {
    spreadsheetId: sid,
    spreadsheetUrl: g && g.isD1 ? '' : `https://docs.google.com/spreadsheets/d/${sid}/edit`,
    storageMode: g && g.isD1 ? 'd1' : 'sheets',
    clientLink: `${origin}/Pagina_Cliente.html?s=${sid}`,
    setupConcluido: String(cfgMap['SETUP_CONCLUIDO'] || 'NAO').toUpperCase() === 'SIM',
    nome: cfgMap['STUDIO_NOME'] || 'Meu Studio de Unhas',
    profissional: cfgMap['PROFISSIONAL_NOME'] || 'Manicure & Nail Designer',
    loginId: cfgMap['ADMIN_LOGIN_ID'] || '',
    whatsapp: cfgMap['WHATSAPP_STUDIO'] || '',
    pixChave: cfgMap['PIX_CHAVE'] || '',
    pixRecebedor: cfgMap['PIX_RECEBEDOR'] || 'STUDIO NAILS',
    pixCidade: cfgMap['PIX_CIDADE'] || 'SAO PAULO',
    temaCor: cfgMap['TEMA_COR'] || 'pink-gold',
    horarioInicio: cfgMap['HORARIO_INICIO'] || cfgMap['HORA_ABERTURA'] || '09:00',
    horarioFim: cfgMap['HORARIO_FIM'] || cfgMap['HORA_FECHAMENTO'] || '19:00',
    almocoInicio: cfgMap['ALMOCO_INICIO'] || '12:00',
    almocoFim: cfgMap['ALMOCO_FIM'] || '13:00',
    diasAtendimento: cfgMap['DIAS_ATENDIMENTO'] || '1,2,3,4,5,6',
    intervaloMinutos: clampStep(cfgMap['INTERVALO_MINUTOS'] || 60),
    sincronizarAgenda: cfgMap['SINCRONIZAR_AGENDA'] || 'SIM',
    instagram: cfgMap['INSTAGRAM_STUDIO'] || '',
    endereco: cfgMap['ENDERECO_STUDIO'] || '',
  };
  studio.horariosSemana = parseWeeklySchedule(cfgMap['HORARIOS_SEMANA'], studio);
  return { studio, cfgMap };
}

// Versão segura para a cliente: sem loginId, link da planilha e flag interna de agenda.
export function publicStudio(studio) {
  const { loginId, spreadsheetUrl, sincronizarAgenda, ...rest } = studio;
  return rest;
}

export async function assertKnownStudio(g, env, sid) {
  const rows = await g.readTab(env.MASTER_SPREADSHEET_ID, 'Contas_Manicures');
  const ok = sid && rows.slice(1).some((r) => r && r[3] === sid);
  if (!ok) throw new UserError('Studio não encontrado.');
}

export async function readCategorias(g, sid) {
  const rows = await g.readTab(sid, 'Categorias');
  const list = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    if (r && r[0]) {
      list.push({
        id: r[0],
        nome: r[1] || 'Geral',
        icone: r[2] || '💅',
        ordem: Number(r[3] || i),
        ativo: String(r[4] || 'SIM').toUpperCase() === 'SIM',
      });
    }
  }
  if (list.length === 0) return DEFAULT_CATEGORIAS.map((c) => ({ ...c }));
  return list.sort((a, b) => a.ordem - b.ordem);
}

function parseFotosExtras(raw) {
  if (!raw) return [];
  const s = String(raw).trim();
  if (!s) return [];
  if (s.startsWith('[')) {
    try {
      const arr = JSON.parse(s);
      if (Array.isArray(arr)) return arr.map((u) => String(u || '').trim()).filter(Boolean).slice(0, 7);
    } catch {}
  }
  return s.split(/[\n,]/).map((u) => u.trim()).filter(Boolean).slice(0, 7);
}

// Todos os serviços (ativos ou não), com `ativo` booleano e `fotosExtras` (até 7 URLs).
export async function readCatalogo(g, sid) {
  const rows = await g.readTab(sid, 'Catalogo');
  const list = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    if (r && r[0]) {
      list.push({
        id: r[0], nome: r[1] || '', descricao: r[2] || '',
        preco: Number(r[3] || 0), duracaoMin: Number(r[4] || 60),
        fotoUrl: r[5] || '', categoria: r[6] || 'Alongamentos',
        ativo: String(r[7] || 'SIM').toUpperCase() === 'SIM',
        fotosExtras: parseFotosExtras(r[8]),
      });
    }
  }
  return list;
}

// Linhas cruas (inclui cabeçalho na posição 0), como a planilha guarda.
export async function readAgendamentos(g, sid) {
  return g.readTab(sid, 'Agendamentos');
}

const COL = (i) => String.fromCharCode(65 + i); // 0 -> 'A' (Agendamentos tem 14 colunas)

// Muda só algumas colunas de UMA reserva, sem regravar a aba (reservas novas gravadas no meio
// do caminho continuam lá). rows/i vêm da leitura; changes = { coluna: valor }.
// Antes de gravar confere de novo o ID naquela linha; se a linha mudou de lugar, recusa.
export async function updateBookingRow(g, sid, rows, i, changes) {
  const row = rows && rows[i];
  if (!row || !row[0]) {
    throw new UserError('Reserva não encontrada.');
  }
  const cols = Object.keys(changes).map(Number);
  const from = Math.min(...cols);
  const to = Math.max(...cols);
  const values = [];
  for (let c = from; c <= to; c++) values.push(c in changes ? changes[c] : (row[c] ?? ''));
  const line = i + 1;
  const now = await g.readRange(sid, `Agendamentos!A${line}`);
  if (!now[0] || now[0][0] !== row[0]) {
    throw new UserError('A agenda mudou enquanto salvava. Atualize a página e tente de novo.');
  }
  await g.updateRange(sid, `Agendamentos!${COL(from)}${line}:${COL(to)}${line}`, [values]);
  for (const c of cols) row[c] = changes[c];
}
