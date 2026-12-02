// Worker Cloudflare d'aardesign.fr : sert le site statique et fait tourner
// les fonctions /api/* (écrites au format Vercel) sans les modifier.
// Les clés (GITHUB_TOKEN, RESEND_API_KEY, etc.) se règlent dans le tableau de bord Cloudflare.

import auth from './api/auth.js';
import generateDesc from './api/generate-desc.js';
import getConfig from './api/get-config.js';
import listAssets from './api/list-assets.js';
import notifySignup from './api/notify-signup.js';
import projet from './api/projet.js';
import saveConfig from './api/save-config.js';
import sendMessage from './api/send-message.js';
import trackVisit from './api/track-visit.js';
import translate from './api/translate.js';
import uploadImage from './api/upload-image.js';
import verifyAuth from './api/verify-auth.js';

// GitHub refuse toute requête sans en-tête User-Agent (erreur 403). Node/Vercel en envoie un
// par défaut, pas les Workers : on l'ajoute pour les appels vers api.github.com.
const fetchOriginal = globalThis.fetch.bind(globalThis);
globalThis.fetch = (input, init) => {
  const url = typeof input === 'string' ? input : (input && input.url) || String(input);
  if (url.startsWith('https://api.github.com/')) {
    const headers = new Headers((init && init.headers) || (input && input.headers) || {});
    if (!headers.has('user-agent')) headers.set('user-agent', 'aardesign-worker');
    return fetchOriginal(input, { ...(init || {}), headers });
  }
  return fetchOriginal(input, init);
};

const API = {
  'auth': auth,
  'generate-desc': generateDesc,
  'get-config': getConfig,
  'list-assets': listAssets,
  'notify-signup': notifySignup,
  'save-config': saveConfig,
  'send-message': sendMessage,
  'track-visit': trackVisit,
  'translate': translate,
  'upload-image': uploadImage,
  'verify-auth': verifyAuth,
};

// Adaptateur : transforme une Request Cloudflare en (req, res) façon Vercel.
async function runHandler(handler, request, env, query) {
  const url = new URL(request.url);
  const headers = {};
  request.headers.forEach((v, k) => { headers[k.toLowerCase()] = v; });
  // Équivalents des en-têtes géo de Vercel
  const cf = request.cf || {};
  if (cf.country) headers['x-vercel-ip-country'] = cf.country;
  if (cf.city) headers['x-vercel-ip-city'] = cf.city;
  if (cf.regionCode) headers['x-vercel-ip-country-region'] = cf.regionCode;
  headers['x-forwarded-proto'] = 'https';
  headers['host'] = url.host;

  let body;
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    const raw = await request.text();
    const type = headers['content-type'] || '';
    if (type.includes('application/json')) {
      try { body = JSON.parse(raw); } catch { body = {}; }
    } else {
      body = raw;
    }
  }

  const req = { method: request.method, headers, body, query: query || Object.fromEntries(url.searchParams), url: url.pathname + url.search,
    fetchAsset: (p) => env.ASSETS.fetch(new Request(new URL(p, url))) };

  let statusCode = 200;
  const outHeaders = new Headers();
  let payload = null;
  let done;
  const finished = new Promise((r) => { done = r; });
  const finish = (data) => { if (payload === null) payload = data ?? ''; done(); };

  const res = {
    setHeader(k, v) { outHeaders.set(k, String(v)); return res; },
    getHeader(k) { return outHeaders.get(k); },
    status(c) { statusCode = c; return res; },
    json(obj) { outHeaders.set('content-type', 'application/json; charset=utf-8'); finish(JSON.stringify(obj)); return res; },
    send(data) {
      if (data !== null && typeof data === 'object' && !(data instanceof Uint8Array)) {
        outHeaders.set('content-type', 'application/json; charset=utf-8');
        data = JSON.stringify(data);
      }
      finish(data);
      return res;
    },
    end(data) { finish(data); return res; },
    redirect(a, b) {
      const code = typeof a === 'number' ? a : (b ? a : 307);
      const loc = typeof a === 'number' ? b : a;
      statusCode = code; outHeaders.set('location', loc); finish('');
      return res;
    },
  };

  try {
    await handler(req, res);
    if (payload === null) done();
  } catch (e) {
    return new Response(JSON.stringify({ error: 'Erreur serveur' }), { status: 500, headers: { 'content-type': 'application/json' } });
  }
  await finished;
  const noBody = statusCode === 204 || statusCode === 304 || request.method === 'HEAD';
  return new Response(noBody ? null : payload, { status: statusCode, headers: outHeaders });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    // /api/<nom>
    if (path.startsWith('/api/')) {
      const name = path.slice(5);
      const handler = API[name];
      if (!handler) return new Response(JSON.stringify({ error: 'Not found' }), { status: 404, headers: { 'content-type': 'application/json' } });
      return runHandler(handler, request, env);
    }

    // /projets/<slug> : page projet avec balises SEO
    if (path.startsWith('/projets/')) {
      const slug = decodeURIComponent(path.slice(9));
      return runHandler(projet, request, env, { slug });
    }

    // /en et /en/* : même appli que l'accueil (comme sur Vercel)
    if (path === '/en' || path.startsWith('/en/')) {
      const home = new URL('/', url);
      return env.ASSETS.fetch(new Request(home, request));
    }

    return env.ASSETS.fetch(request);
  },
};
