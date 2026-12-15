// Entrada do Worker: /api/rpc, /api/oauth/*, /api/photos/*, redirecionamento de / e assets estáticos.
import { createGoogle } from './google.js';
import { createD1Store } from './d1Store.js';
import { handleRpc } from './rpc.js';
import { handleOAuthStart, handleOAuthCallback } from './oauth.js';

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
