import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createFakeGoogle } from './fakeGoogle.js';
import { createGoogle, resetGoogleTokenCache } from '../src/google.js';
import { adminHandlers as adm, defaultCatalogTabs } from '../src/handlers/admin.js';
import { publicHandlers as pub } from '../src/handlers/public.js';
import { UserError } from '../src/errors.js';

const SID = 'studio-sched';
const MASTER = 'master-1';
const HEAD = ['ID', 'Data', 'HoraInicio', 'HoraFim', 'ClienteNome', 'ClienteWhatsApp', 'ServicoID', 'ServicoNome', 'Valor', 'MetodoPagamento', 'StatusPagamento', 'StatusReserva', 'CalendarEventID', 'CriadoEm'];
// 2030-01-06 = Dom (0), 2030-01-07 = Seg (1), 2030-01-08 = Ter (2), 2030-01-09 = Qua (3)
const SUN = '2030-01-06';
const MON = '2030-01-07';
const TUE = '2030-01-08';
const WED = '2030-01-09';

function seed(extraCfg = []) {
  return {
    [MASTER]: { Contas_Manicures: [['Email', 'P', 'S', 'SheetId'], ['ana@x.com', 'Ana', 'Studio Ana', SID]] },
    [SID]: {
      Configuracoes: [
        ['Chave', 'Valor', 'Descricao'],
        ['STUDIO_NOME', 'Studio Ana', ''],
        ['HORARIO_INICIO', '09:00', ''],
        ['HORARIO_FIM', '18:00', ''],
        ['ALMOCO_INICIO', '12:00', ''],
        ['ALMOCO_FIM', '13:00', ''],
        ['DIAS_ATENDIMENTO', '1,2,3,4,5', ''],
        ['INTERVALO_MINUTOS', '60', ''],
        ['GCAL_REFRESH_TOKEN', 'rt-cal', ''],
        ['SINCRONIZAR_AGENDA', 'SIM', ''],
        ...extraCfg,
      ],
      Categorias: [['ID', 'Nome', 'Icone', 'Ordem', 'Ativo'], ['CAT-1', 'Alongamentos', '💅', '1', 'SIM']],
      Catalogo: [
        ['ID', 'Nome', 'Descricao', 'Preco', 'DuracaoMin', 'FotoUrl', 'Categoria', 'Ativo', 'FotosExtras'],
        ['S60', 'Manicure', 'd', '60', '60', 'https://img.example/1.jpg', 'Alongamentos', 'SIM', JSON.stringify(['https://img.example/2.jpg'])],
        ['S120', 'Fibra', 'd', '180', '120', '', 'Alongamentos', 'SIM', ''],
      ],
      Agendamentos: [
        HEAD,
        ['AG-1', MON, '09:00', '10:00', 'Bia', '5511997778888', 'S60', 'Manicure', '60', 'NO_LOCAL', 'PAGAR_NO_STUDIO', 'RESERVADO', 'ev-real-1', ''],
      ],
    },
  };
}

let fake, g, admCtx, pubCtx;
function setup(extraCfg = [], opts = {}) {
  resetGoogleTokenCache();
  fake = createFakeGoogle(seed(extraCfg), opts);
  g = createGoogle({ GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'sec', GOOGLE_REFRESH_TOKEN: 'rt' }, fake.fetch);
  const now = new Date('2030-01-05T12:00:00Z');
  admCtx = { env: { MASTER_SPREADSHEET_ID: MASTER }, g, origin: 'https://w.example', waitUntil() {}, session: { sid: SID, email: 'ana@x.com' }, now };
  pubCtx = { env: { MASTER_SPREADSHEET_ID: MASTER }, g, sid: SID, origin: 'https://w.example', waitUntil() {}, now };
}

describe('horários por dia da semana e datas especiais', () => {
  beforeEach(() => setup());

  it('salva e aplica horários diferentes por dia da semana (faixa com pausa vs horários fixos vs fechado)', async () => {
    const horariosSemana = {
      '0': { ativo: false, inicio: '09:00', fim: '17:00', pausaInicio: '', pausaFim: '', horarios: [] },
      '1': { ativo: true, inicio: '08:00', fim: '16:00', pausaInicio: '12:00', pausaFim: '13:00', horarios: [] },
      '2': { ativo: true, inicio: '09:00', fim: '19:00', pausaInicio: '', pausaFim: '', horarios: ['08:30', '11:00', '15:30'] },
      '3': { ativo: false, inicio: '09:00', fim: '18:00', pausaInicio: '', pausaFim: '', horarios: [] },
      '4': { ativo: true, inicio: '10:00', fim: '14:00', pausaInicio: '', pausaFim: '', horarios: [] },
      '5': { ativo: true, inicio: '09:00', fim: '18:00', pausaInicio: '12:00', pausaFim: '13:00', horarios: [] },
      '6': { ativo: true, inicio: '09:00', fim: '13:00', pausaInicio: '', pausaFim: '', horarios: [] },
    };
    const dash = await adm.adminSaveWeeklySchedule(admCtx, { horariosSemana });
    expect(dash.horariosSemana['2'].horarios).toEqual(['08:30', '11:00', '15:30']);
    expect(dash.horariosSemana['3'].ativo).toBe(false);

    // Segunda (faixa 08:00-16:00, pausa 12:00-13:00, AG-1 às 09:00)
    const monSlots = await pub.getAvailableSlotsForDate(pubCtx, { data: MON, servicoId: 'S60' });
    expect(monSlots.filter((s) => s.disponivel).map((s) => s.horaInicio)).toEqual(['08:00', '10:00', '11:00', '13:00', '14:00', '15:00']);

    // Segunda com serviço de 120 min: 11:00 não pode estourar almoço (12:00) e 15:00 não pode estourar fechamento (16:00)
    const mon120 = await pub.getAvailableSlotsForDate(pubCtx, { data: MON, duracaoMinutos: 120 });
    expect(mon120.filter((s) => s.disponivel).map((s) => s.horaInicio)).toEqual(['10:00', '13:00', '14:00']);

    // Terça: horários fixos
    const tueSlots = await pub.getAvailableSlotsForDate(pubCtx, { data: TUE, servicoId: 'S60' });
    expect(tueSlots.map((s) => ({ h: s.horaInicio, fim: s.horaFim, ok: s.disponivel }))).toEqual([
      { h: '08:30', fim: '09:30', ok: true },
      { h: '11:00', fim: '12:00', ok: true },
      { h: '15:30', fim: '16:30', ok: true },
    ]);

    // Quarta: fechada
    expect(await pub.getAvailableSlotsForDate(pubCtx, WED, 'S60')).toEqual([]);
  });

  it('valida erros em adminSaveWeeklySchedule', async () => {
    await expect(adm.adminSaveWeeklySchedule(admCtx, { horariosSemana: { '9': { ativo: true } } })).rejects.toThrow(UserError);
    await expect(adm.adminSaveWeeklySchedule(admCtx, {
      horariosSemana: { '1': { ativo: true, inicio: '18:00', fim: '09:00' } },
    })).rejects.toThrow(UserError);
    await expect(adm.adminSaveWeeklySchedule(admCtx, {
      horariosSemana: { '1': { ativo: true, inicio: '09:00', fim: '18:00', pausaInicio: '19:00', pausaFim: '20:00' } },
    })).rejects.toThrow(UserError);
    await expect(adm.adminSaveWeeklySchedule(admCtx, {
      horariosSemana: { '1': { ativo: true, horarios: ['25:99'] } },
    })).rejects.toThrow(UserError);
  });

  it('cria aba Horarios_Especiais automaticamente e aplica FECHADO / ESPECIAL com precedência sobre a semana', async () => {
    expect(fake.db[SID].Horarios_Especiais).toBeUndefined();

    // Fecha segunda-feira (feriado)
    await adm.adminSaveSpecialDay(admCtx, { data: MON, tipo: 'FECHADO', motivo: 'Feriado Municipal' });
    expect(fake.db[SID].Horarios_Especiais).toBeDefined();
    expect(await pub.getAvailableSlotsForDate(pubCtx, MON, 'S60')).toEqual([]);

    // Abre domingo com horários fixos especiais
    await adm.adminSaveSpecialDay(admCtx, { data: SUN, tipo: 'ESPECIAL', horarios: ['10:00', '14:00'], motivo: 'Plantão Noivas' });
    const sunSlots = await pub.getAvailableSlotsForDate(pubCtx, SUN, 'S60');
    expect(sunSlots.map((s) => s.horaInicio)).toEqual(['10:00', '14:00']);

    // Remove a exceção da segunda-feira -> volta a abrir normalmente
    await adm.adminDeleteSpecialDay(admCtx, { data: MON });
    const monBack = await pub.getAvailableSlotsForDate(pubCtx, MON, 'S60');
    expect(monBack.some((s) => s.disponivel)).toBe(true);
  });

  it('adminBlockDateRange bloqueia período de férias e rejeita > 60 dias', async () => {
    const res = await adm.adminBlockDateRange(admCtx, { dataInicio: MON, dataFim: WED, motivo: 'Férias' });
    expect(res.blockedCount).toBe(3);
    expect(await pub.getAvailableSlotsForDate(pubCtx, MON, 'S60')).toEqual([]);
    expect(await pub.getAvailableSlotsForDate(pubCtx, TUE, 'S60')).toEqual([]);
    expect(await pub.getAvailableSlotsForDate(pubCtx, WED, 'S60')).toEqual([]);

    await expect(adm.adminBlockDateRange(admCtx, {
      dataInicio: '2030-01-01', dataFim: '2030-04-01', motivo: 'Longo demais',
    })).rejects.toThrow(/60 dias/);
    await expect(adm.adminBlockDateRange(admCtx, {
      dataInicio: WED, dataFim: MON,
    })).rejects.toThrow(UserError);
  });

  it('leitura bidirecional da Google Agenda bloqueia slots e aparece em adminGetDayAgenda (com fallback seguro se falhar)', async () => {
    setup([], {
      calendarEvents: [
        {
          id: 'gcal-ext-1',
          summary: 'Dentista',
          start: { dateTime: `${MON}T14:00:00-03:00` },
          end: { dateTime: `${MON}T15:30:00-03:00` },
        },
      ],
    });
    const agenda = await adm.adminGetDayAgenda(admCtx, { data: MON });
    expect(agenda.data).toBe(MON);
    expect(agenda.regraAplicada).toBe('SEMANAL');
    expect(agenda.agendamentos).toHaveLength(1);
    expect(agenda.eventosAgenda).toHaveLength(1);
    expect(agenda.eventosAgenda[0]).toMatchObject({ id: 'gcal-ext-1', summary: 'Dentista', horaInicio: '14:00', horaFim: '15:30' });
    // 14:00 e 15:00 ocupados pelo Dentista (14:00-15:30)
    expect(agenda.slotsDisponiveis.find((s) => s.horaInicio === '14:00').disponivel).toBe(false);
    expect(agenda.slotsDisponiveis.find((s) => s.horaInicio === '15:00').disponivel).toBe(false);
    expect(agenda.slotsDisponiveis.find((s) => s.horaInicio === '16:00').disponivel).toBe(true);

    // adminGetSlots respeita duração
    const slotsRes = await adm.adminGetSlots(admCtx, { data: MON, duracaoMinutos: 120 });
    expect(slotsRes.data).toBe(MON);
    expect(slotsRes.slots.find((s) => s.horaInicio === '13:00').disponivel).toBe(false); // 13-15 bate no Dentista 14-15:30
    expect(slotsRes.slots.find((s) => s.horaInicio === '16:00').disponivel).toBe(true);  // 16-18 livre

    // Se a API do Calendar falhar (500), slots continuam funcionando com fallback []
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    fake.fail(500, /\/calendar\//);
    const fallbackSlots = await pub.getAvailableSlotsForDate(pubCtx, MON, 'S60');
    expect(fallbackSlots.find((s) => s.horaInicio === '14:00').disponivel).toBe(true);
  });

  it('adminRescheduleBooking reagenda, bloqueia conflito e atualiza evento na Google Agenda; adminSaveBookingNote salva nota sanitizada', async () => {
    const dash = await adm.adminRescheduleBooking(admCtx, { id: 'AG-1', novaData: TUE, novaHora: '14:00' });
    const ag = dash.agendamentos.find((x) => x.id === 'AG-1');
    expect(ag.data).toBe(TUE);
    expect(ag.horaInicio).toBe('14:00');
    expect(ag.horaFim).toBe('15:00');
    const patches = fake.calls.filter((c) => c.method === 'PATCH' && c.path.includes('/calendar/v3/calendars/primary/events/ev-real-1'));
    expect(patches).toHaveLength(1);
    expect(patches[0].body.start.dateTime).toBe(`${TUE}T14:00:00`);

    // Cria outra reserva às 16:00 e tenta reagendar AG-1 para 16:00 -> conflito
    fake.db[SID].Agendamentos.push(['AG-2', TUE, '16:00', '17:00', 'Cla', '5511911112222', 'S60', 'Manicure', '60', 'NO_LOCAL', 'PAGAR_NO_STUDIO', 'RESERVADO', 'GCAL-AG-2', '']);
    await expect(adm.adminRescheduleBooking(admCtx, { id: 'AG-1', novaData: TUE, novaHora: '16:00' })).rejects.toThrow(/Conflito/);

    // Salva observação (com tentativa de fórmula neutralizada)
    const dash2 = await adm.adminSaveBookingNote(admCtx, { id: 'AG-1', nota: '=SUM(1,2) Cliente prefere esmalte fosco' });
    expect(dash2.agendamentos.find((x) => x.id === 'AG-1').nota).toBe('=SUM(1,2) Cliente prefere esmalte fosco');
    expect(fake.isLive(SID, 'Agendamentos', 1, 14)).toBe(false);
  });

  it('getPublicBootstrapData retorna horariosSemana, horariosEspeciais, diasAbertos e fotosExtras', async () => {
    await adm.adminSaveSpecialDay(admCtx, { data: MON, tipo: 'FECHADO', motivo: 'Folga' });
    const boot = await pub.getPublicBootstrapData(pubCtx);
    expect(boot.horariosSemana['1'].ativo).toBe(true);
    expect(boot.horariosSemana['0'].ativo).toBe(false);
    expect(boot.horariosEspeciais).toHaveLength(1);
    expect(boot.horariosEspeciais[0].data).toBe(MON);
    expect(boot.diasAbertos).not.toContain(MON);
    expect(boot.diasAbertos).not.toContain(SUN);
    expect(boot.diasAbertos).toContain(TUE);
    expect(boot.openDates).toEqual(boot.diasAbertos);
    expect(boot.catalogo.find((s) => s.id === 'S60').fotosExtras).toEqual(['https://img.example/2.jpg']);
  });

  it('modo horários fixos ignora pausa herdada do almoço e slots ocupados expõem origem (RESERVA, BLOQUEIO, GOOGLE, PAUSA)', async () => {
    setup([], {
      calendarEvents: [
        {
          id: 'gcal-ext-2',
          summary: 'Médico',
          start: { dateTime: `${MON}T15:00:00-03:00` },
          end: { dateTime: `${MON}T16:00:00-03:00` },
        },
      ],
    });
    // Adiciona um bloqueio manual às 11:00-12:00 na segunda
    fake.db[SID].Agendamentos.push([
      'BLQ-1', MON, '11:00', '12:00', '🔒 BLOQUEIO', '', 'BLOQUEIO', 'Folga curta', '0', 'BLOQUEIO', 'BLOQUEADO', 'BLOQUEADO', 'GCAL-BLQ-1', '',
    ]);

    // Em modo faixa (segunda), verifica origem exata de cada tipo de bloqueio
    const agenda = await adm.adminGetDayAgenda(admCtx, { data: MON });
    const byH = Object.fromEntries(agenda.slotsDisponiveis.map((s) => [s.horaInicio, s]));
    expect(byH['09:00']).toMatchObject({ disponivel: false, motivo: 'OCUPADO', origem: 'RESERVA' });
    expect(byH['10:00']).toMatchObject({ disponivel: true, motivo: 'LIVRE' });
    expect(byH['10:00'].origem).toBeUndefined();
    expect(byH['11:00']).toMatchObject({ disponivel: false, motivo: 'OCUPADO', origem: 'BLOQUEIO' });
    expect(byH['12:00']).toMatchObject({ disponivel: false, motivo: 'OCUPADO', origem: 'PAUSA' });
    expect(byH['15:00']).toMatchObject({ disponivel: false, motivo: 'OCUPADO', origem: 'GOOGLE' });

    // Em modo horários fixos com pausa herdada (12:00-13:00), 11:15 com 60 min NÃO é bloqueado pela pausa!
    await adm.adminSaveWeeklySchedule(admCtx, {
      horariosSemana: {
        '2': { ativo: true, inicio: '09:00', fim: '18:00', pausaInicio: '12:00', pausaFim: '13:00', horarios: ['11:15', '12:00', '14:00'] },
      },
    });
    const fixedSlots = await pub.getAvailableSlotsForDate(pubCtx, { data: TUE, servicoId: 'S60' });
    expect(fixedSlots.map((s) => ({ h: s.horaInicio, ok: s.disponivel }))).toEqual([
      { h: '11:15', ok: true },
      { h: '12:00', ok: true },
      { h: '14:00', ok: true },
    ]);

    // defaultCatalogTabs não contém URLs Unsplash
    const def = defaultCatalogTabs();
    expect(JSON.stringify(def.Catalogo)).not.toContain('unsplash.com');
  });
});
