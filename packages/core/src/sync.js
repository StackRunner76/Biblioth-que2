/**
 * Synchronisation avec un serveur Biblio (server/server.mjs), qui expose la route ./api/state.
 * Sans serveur (GitHub Pages, Netlify, aperçu local), la route n’existe pas : l’application reste 100 % locale.
 *
 * Le serveur numérote chaque enregistrement (version). Un envoi précise la version sur laquelle il se base :
 * si un autre appareil a enregistré entre-temps, le serveur refuse (409) et renvoie sa version, pour que
 * l’utilisateur choisisse laquelle garder au lieu d’écraser sans le savoir.
 */
export const API_STATE = './api/state';

function request(fetchFn, url, init, ms) {
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), ms) : 0;
  return fetchFn(url, { ...init, cache: 'no-store', signal: ctrl ? ctrl.signal : undefined }).finally(() => clearTimeout(timer));
}

async function readJson(r) {
  try {
    return await r.json();
  } catch (e) {
    return null;
  }
}

/**
 * Lit la bibliothèque du serveur.
 * @returns {Promise<{status:'ok', version:number, state:object|null} | {status:'absent'} | {status:'offline'}>}
 *   absent : pas de serveur Biblio à cette adresse (hébergement statique) ; offline : serveur injoignable.
 */
export async function pullRemote(fetchFn, { url = API_STATE, timeout = 4000 } = {}) {
  let r;
  try {
    r = await request(fetchFn, url, { headers: { Accept: 'application/json' } }, timeout);
  } catch (e) {
    return { status: 'offline' };
  }
  if (r.status === 404 || r.status === 405) return { status: 'absent' };
  if (!r.ok) return { status: 'offline' };
  const j = await readJson(r);
  // Un hébergement statique qui renvoie index.html pour toute adresse répond 200 mais pas en JSON.
  if (!j || !Number.isInteger(j.version)) return { status: 'absent' };
  return { status: 'ok', version: j.version, state: j.state ?? null };
}

/**
 * Envoie la bibliothèque au serveur.
 * @param {object} state        état complet
 * @param {number} baseVersion  version du serveur sur laquelle cet état a été construit
 * @returns {Promise<{status:'ok', version:number} | {status:'conflict', version:number, state:object|null}
 *   | {status:'toolarge'} | {status:'offline'}>}
 */
export async function pushRemote(fetchFn, state, baseVersion, { url = API_STATE, timeout = 15000 } = {}) {
  let r;
  try {
    r = await request(fetchFn, url, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ baseVersion, state }),
    }, timeout);
  } catch (e) {
    return { status: 'offline' };
  }
  const j = await readJson(r);
  if (r.status === 409 && j && Number.isInteger(j.version)) return { status: 'conflict', version: j.version, state: j.state ?? null };
  if (r.status === 413) return { status: 'toolarge' };
  if (r.ok && j && Number.isInteger(j.version)) return { status: 'ok', version: j.version };
  return { status: 'offline' };
}
