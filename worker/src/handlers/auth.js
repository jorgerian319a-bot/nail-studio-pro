// Login por PIN (e-mail + PIN), login nativo Google, troca de PIN, revogação de sessões e status.
import { signToken } from '../session.js';
import { UserError } from '../errors.js';
import { hashPin } from '../util.js';
import { loadStudio } from '../studio.js';
import { upsertConfig } from '../calendar.js';
import { getFailures, isOverLimit, recordFailure, clearFailures } from '../rateLimit.js';

const STUDIO_TTL = 30 * 24 * 60 * 60;
const PENDING_TTL = 30 * 60;

export async function findAccountByEmail(g, env, email) {
  const clean = String(email || '').trim().toLowerCase();
  if (!clean) return null;
  const rows = await g.readTab(env.MASTER_SPREADSHEET_ID, 'Contas_Manicures');
  const conta = rows.slice(1).find((r) => r && String(r[0] || '').trim().toLowerCase() === clean);
  if (!conta || !conta[3]) return null;
  return { email: clean, sid: conta[3] };
}

export async function readTokenVersion(g, sid) {
  const rows = await g.readTab(sid, 'Configuracoes');
  for (let i = 1; i < rows.length; i++) {
    if (rows[i] && String(rows[i][0]).trim() === 'TOKEN_VERSION') {
      const n = Number(rows[i][1]);
      return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
    }
  }
  return 0;
}

export function issueStudioSession(env, { sid, email, tv = 0 }, now) {
  const payload = { kind: 'studio', sid, email };
  if (Number(tv) > 0) payload.tv = Math.floor(Number(tv));
  return signToken(payload, env.SESSION_SECRET, STUDIO_TTL, now ? new Date(now).getTime() : undefined);
}

export const authHandlers = {
  async authenticateAdmin(ctx, { loginId, pin } = {}) {
    const { env, g } = ctx;
    const email = String(loginId || '').trim().toLowerCase();
    if (!email) throw new UserError('Informe o e-mail da sua conta Google.');
    if (!String(pin ?? '').trim()) throw new UserError('Informe seu PIN.');
    const key = `pin:${email}`;

    const failures = await getFailures(env.RATE_LIMIT, key);
    if (isOverLimit(failures)) {
      throw new UserError('Muitas tentativas. Tente novamente em 15 minutos.');
    }

    const conta = await findAccountByEmail(g, env, email);
    if (!conta) {
      // Sem gravação no KV: e-mail desconhecido não tem PIN a adivinhar (e não gasta a cota diária).
      throw new UserError('Conta não encontrada com este e-mail. Se for seu primeiro acesso, clique em "Criar Meu Acesso com Conta Google" abaixo.');
    }

    const { cfgMap } = await loadStudio(g, conta.sid);
    const inputHash = await hashPin(pin);
    const defaultHash = await hashPin('123456');
    const storedHash = cfgMap['ADMIN_PIN_HASH'] || defaultHash;

    if (inputHash !== storedHash) {
      await recordFailure(env.RATE_LIMIT, key, failures);
      throw new UserError('Senha / PIN incorreto!');
    }
    if (storedHash === defaultHash) {
      throw new UserError('Defina um PIN: entre com Google e crie um novo PIN.');
    }

    await clearFailures(env.RATE_LIMIT, key, failures);
    const tv = Number(cfgMap['TOKEN_VERSION'] || 0) || 0;
    const token = await issueStudioSession(env, { ...conta, tv }, ctx.now);
    return { token, spreadsheetId: conta.sid };
  },

  async authGoogleNative(ctx, { idToken } = {}) {
    const { env, g } = ctx;
    const { email, name } = await g.verifyIdToken(idToken);
    const conta = await findAccountByEmail(g, env, email);
    if (conta) {
      const { studio, cfgMap } = await loadStudio(g, conta.sid, ctx.origin);
      const tv = Number(cfgMap['TOKEN_VERSION'] || 0) || 0;
      const token = await issueStudioSession(env, { ...conta, tv }, ctx.now);
      return {
        status: 'authenticated',
        token,
        studioId: conta.sid,
        spreadsheetId: conta.sid,
        email: conta.email,
        nomeStudio: studio.nome,
      };
    }
    const pendingToken = await signToken(
      { kind: 'pending', email, name: name || '' },
      env.SESSION_SECRET,
      PENDING_TTL,
      ctx.now ? new Date(ctx.now).getTime() : undefined
    );
    return {
      status: 'pending',
      pendingToken,
      token: pendingToken,
      email,
      name: name || '',
    };
  },
};

// Regras de PIN novo (troca de PIN e onboarding). Devolve o PIN limpo.
export function validateNewPin(raw) {
  const pin = String(raw || '').trim();
  if (!/^\d{4,6}$/.test(pin)) throw new UserError('O PIN precisa ter de 4 a 6 números.');
  if (pin === '123456') throw new UserError('Escolha um PIN diferente de 123456.');
  return pin;
}

export const adminAuthHandlers = {
  async adminSetPin(ctx, { novoPin } = {}) {
    const pin = validateNewPin(novoPin);
    const sid = ctx.session.sid;
    const hash = await hashPin(pin);
    const currentTv = await readTokenVersion(ctx.g, sid);
    const nextTv = currentTv + 1;
    await upsertConfig(ctx, sid, {
      ADMIN_PIN_HASH: hash,
      TOKEN_VERSION: String(nextTv),
    });
    const out = { success: true, tokenVersion: nextTv };
    if (ctx.env && ctx.env.SESSION_SECRET) {
      out.token = await issueStudioSession(ctx.env, { sid, email: ctx.session.email || '', tv: nextTv }, ctx.now);
    }
    return out;
  },

  async adminLogoutAllDevices(ctx) {
    const sid = ctx.session.sid;
    const currentTv = await readTokenVersion(ctx.g, sid);
    const nextTv = currentTv + 1;
    await upsertConfig(ctx, sid, { TOKEN_VERSION: String(nextTv) });
    const out = { success: true, tokenVersion: nextTv };
    if (ctx.env && ctx.env.SESSION_SECRET) {
      out.token = await issueStudioSession(ctx.env, { sid, email: ctx.session.email || '', tv: nextTv }, ctx.now);
    }
    return out;
  },

  async checkAuthStatus(ctx) {
    const sid = ctx.session.sid;
    const { studio, cfgMap } = await loadStudio(ctx.g, sid, ctx.origin);
    const defaultHash = await hashPin('123456');
    const stored = cfgMap['ADMIN_PIN_HASH'];
    return {
      setupConcluido: studio.setupConcluido,
      studioNome: studio.nome,
      profissional: studio.profissional,
      spreadsheetId: sid,
      hasPin: !!stored && stored !== defaultHash,
    };
  },
};
