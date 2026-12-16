// Entrada do Worker: /api/rpc, /api/oauth/*, /api/photos/*, /api/app-version, redirecionamento de / e assets estáticos.
import { createGoogle } from './google.js';
import { createD1Store } from './d1Store.js';
import { handleRpc } from './rpc.js';
import { handleOAuthStart, handleOAuthCallback } from './oauth.js';

const APP_VERSION_CACHE_TTL_MS = 30 * 60 * 1000;
const GITHUB_RELEASE_TIMEOUT_MS = 2500;
const DEFAULT_APK_REPO = 'jorgerian319a-bot/nail-studio-pro';
const DEFAULT_APK_VERSION = '4.1.1';
const DEFAULT_APK_NOTES = 'Nova versão disponível com melhorias de desempenho e correções.';

function extractReleaseNotes(body) {
  const lines = String(body || '').split(/\r?\n/);
  for (const raw of lines) {
    const clean = raw
      .trim()
      .replace(/^#+\s*/, '')
      .replace(/^[-*•]\s*/, '')
      .replace(/\*\*/g, '')
      .trim();
    if (!clean || /^[-_*=]{3,}$/.test(clean)) continue;
    return clean.slice(0, 120);
  }
  return DEFAULT_APK_NOTES;
}

function buildFallbackAppVersion(env) {
  const repo = String((env && env.LATEST_APK_REPO) || DEFAULT_APK_REPO).trim();
  const latestVersion = String((env && env.LATEST_APK_VERSION) || DEFAULT_APK_VERSION).trim().replace(/^v/i, '') || DEFAULT_APK_VERSION;
  return {
    ok: true,
    latestVersion,
    downloadUrl: `https://github.com/${repo}/releases/latest/download/NailStudioPro.apk`,
    releaseUrl: `https://github.com/${repo}/releases/latest`,
    notes: DEFAULT_APK_NOTES,
  };
}

async function resolveAppVersion(env, fetchImpl, cache) {
  const fallback = buildFallbackAppVersion(env);
  const repo = String((env && env.LATEST_APK_REPO) || '').trim();
  const disabled = Boolean(env && env.DISABLE_GITHUB_RELEASE_CHECK && !/^(0|false|no|nao)$/i.test(String(env.DISABLE_GITHUB_RELEASE_CHECK)));
  if (!repo || disabled) return fallback;

  const hit = cache.get(repo);
  if (hit && Date.now() < hit.expiresAt) return hit.data;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), GITHUB_RELEASE_TIMEOUT_MS);
  try {
    const res = await fetchImpl(`https://api.github.com/repos/${repo}/releases/latest`, {
      method: 'GET',
      headers: {
        'User-Agent': 'NailStudioPro-Worker',
        Accept: 'application/vnd.github+json',
      },
      signal: controller.signal,
    });
    if (!res || !res.ok) return fallback;
    const data = await res.json();
    if (!data || typeof data !== 'object') return fallback;

    const latestVersion = String(data.tag_name || '').trim().replace(/^v/i, '') || fallback.latestVersion;
    const assets = Array.isArray(data.assets) ? data.assets : [];
    const apkAsset = assets.find((a) => {
      if (!a || typeof a.browser_download_url !== 'string') return false;
      const nameOrUrl = String(a.name || a.browser_download_url);
      return /\.apk(?:\?.*)?$/i.test(nameOrUrl) && /^https:\/\//i.test(a.browser_download_url);
    });
    const downloadUrl = apkAsset ? apkAsset.browser_download_url : fallback.downloadUrl;
    const releaseUrl = (typeof data.html_url === 'string' && /^https:\/\//i.test(data.html_url))
      ? data.html_url
      : fallback.releaseUrl;
    const notes = extractReleaseNotes(data.body);

    const payload = { ok: true, latestVersion, downloadUrl, releaseUrl, notes };
    cache.set(repo, { data: payload, expiresAt: Date.now() + APP_VERSION_CACHE_TTL_MS });
    return payload;
  } catch {
    return fallback;
  } finally {
    clearTimeout(timer);
  }
}

async function handleAppVersion(request, env, fetchImpl, cache) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response(JSON.stringify({ ok: false, error: 'Método não permitido.' }), {
      status: 405,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  }
  const payload = await resolveAppVersion(env, fetchImpl, cache);
  return new Response(request.method === 'HEAD' ? null : JSON.stringify(payload), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'public, max-age=300',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

function createStore(env, fetchImpl) {
  const google = createGoogle(env, fetchImpl);
  return env && env.DB ? createD1Store(env.DB, env, google) : google;
}

const PHOTO_RE = /^\/api\/photos\/([a-zA-Z0-9_-]+)\/([a-zA-Z0-9_-]+\.(?:jpg|jpeg|png|webp))$/;

async function handlePhoto(request, env, pathname) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Método não permitido.', { status: 405, headers: { 'X-Content-Type-Options': 'nosniff' } });
  }
  const m = PHOTO_RE.exec(pathname);
  if (!m || !env.PHOTOS) {
    return new Response('Foto não encontrada.', { status: 404, headers: { 'X-Content-Type-Options': 'nosniff' } });
  }
  const obj = await env.PHOTOS.get(`photos/${m[1]}/${m[2]}`);
  if (!obj) {
    return new Response('Foto não encontrada.', { status: 404, headers: { 'X-Content-Type-Options': 'nosniff' } });
  }
  const contentType = (obj.httpMetadata && obj.httpMetadata.contentType) || 'application/octet-stream';
  return new Response(request.method === 'HEAD' ? null : obj.body, {
    status: 200,
    headers: {
      'Content-Type': contentType,
      'Cache-Control': 'public, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

export function createWorker({ fetchImpl = fetch } = {}) {
  const appVersionCache = new Map();
  return {
    async fetch(request, env, execCtx) {
      const url = new URL(request.url);
      const { pathname } = url;
      try {
        if (pathname === '/api/rpc') {
          return await handleRpc(request, env, createStore(env, fetchImpl), execCtx);
        }
        if (pathname === '/api/oauth/start') return await handleOAuthStart(request, env);
        if (pathname === '/api/oauth/callback') {
          return await handleOAuthCallback(request, env, createStore(env, fetchImpl));
        }
        if (pathname === '/api/app-version') {
          return await handleAppVersion(request, env, fetchImpl, appVersionCache);
        }
        if (pathname.startsWith('/api/photos/')) {
          return await handlePhoto(request, env, pathname);
        }
      } catch (e) {
        console.error('worker error', { path: pathname, name: e && e.name });
        return new Response('Erro interno. Tente novamente.', {
          status: 500, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
        });
      }
      if (pathname === '/' && (request.method === 'GET' || request.method === 'HEAD')) {
        return new Response(null, { status: 302, headers: { Location: '/App_Manicure.html' } });
      }
      return env.ASSETS.fetch(request);
    },
  };
}

export default createWorker();
