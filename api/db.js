// Serveur de parties Flamme Rouge : stocke chaque partie et ses joueurs dans Upstash Redis.
// Variables d'environnement ajoutées par l'intégration Upstash de Vercel :
// KV_REST_API_URL / KV_REST_API_TOKEN (ou UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN).
const TTL = 60 * 60 * 24 * 14; // une partie est effacée 14 jours après sa dernière modification
const MAX = 400000; // taille maximale d'une partie en caractères

function store() {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  return url && token ? { url: url.replace(/\/$/, ''), token } : null;
}

async function pipe(s, cmds) {
  const r = await fetch(s.url + '/pipeline', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + s.token, 'Content-Type': 'application/json' },
    body: JSON.stringify(cmds),
  });
  if (!r.ok) throw new Error('redis ' + r.status);
  return (await r.json()).map((x) => {
    if (x.error) throw new Error(x.error);
    return x.result;
  });
}

const parse = (v) => {
  try { return v == null ? null : JSON.parse(v); } catch (e) { return null; }
};

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  const s = store();
  let b = req.body || {};
  if (typeof b === 'string') { try { b = JSON.parse(b || '{}'); } catch (e) { b = {}; } }
  if (b.op === 'ping') return res.status(s ? 200 : 503).json({ ok: !!s, error: s ? undefined : 'no_store' });
  if (!s) return res.status(503).json({ error: 'no_store' });

  if (b.op === 'getBrain' || b.op === 'setBrain') {
    try {
      if (b.op === 'getBrain') { const [v] = await pipe(s, [['GET', 'fr:brain']]); return res.json({ value: parse(v) }); }
      const v = JSON.stringify(b.value || null);
      if (!b.value || typeof b.value !== 'object' || v.length > 100000) return res.status(400).json({ error: 'bad_value' });
      await pipe(s, [['SET', 'fr:brain', v]]);
      return res.json({ ok: true });
    } catch (e) { return res.status(500).json({ error: String(e.message || e) }); }
  }
  const code = String(b.code || '');
  if (!/^[A-Z]{4}$/.test(code)) return res.status(400).json({ error: 'bad_code' });
  const uid = b.uid == null ? null : String(b.uid);
  if (uid !== null && !/^[A-Za-z0-9_\-~:@+]{1,80}$/.test(uid)) return res.status(400).json({ error: 'bad_uid' });
  const kG = 'fr:g:' + code, kS = 'fr:s:' + code, kV = 'fr:v:' + code;
  const val = () => {
    const v = JSON.stringify(b.value);
    if (!b.value || typeof b.value !== 'object' || v.length > MAX) throw Object.assign(new Error('bad_value'), { status: 400 });
    return v;
  };

  try {
    switch (b.op) {
      case 'poll': {
        const [v] = await pipe(s, [['GET', kV]]);
        const ver = Number(v) || 0;
        if (ver === b.ver) return res.json({ ver, same: true });
        const [g, h] = await pipe(s, [['GET', kG], ['HGETALL', kS]]);
        const seats = {};
        if (Array.isArray(h)) for (let i = 0; i < h.length; i += 2) seats[h[i]] = parse(h[i + 1]);
        else if (h && typeof h === 'object') for (const k in h) seats[k] = parse(h[k]);
        return res.json({ ver, game: parse(g), seats });
      }
      case 'getGame': {
        const [g] = await pipe(s, [['GET', kG]]);
        return res.json({ value: parse(g) });
      }
      case 'getSeat': {
        if (!uid) return res.status(400).json({ error: 'bad_uid' });
        const [v] = await pipe(s, [['HGET', kS, uid]]);
        return res.json({ value: parse(v) });
      }
      case 'setGame': {
        const r = await pipe(s, [['SET', kG, val(), 'EX', TTL], ['INCR', kV], ['EXPIRE', kV, TTL], ['EXPIRE', kS, TTL]]);
        return res.json({ ver: r[1] });
      }
      case 'setSeat': {
        if (!uid) return res.status(400).json({ error: 'bad_uid' });
        const r = await pipe(s, [['HSET', kS, uid, val()], ['EXPIRE', kS, TTL], ['INCR', kV], ['EXPIRE', kV, TTL]]);
        return res.json({ ver: r[2] });
      }
      case 'delSeat': {
        if (!uid) return res.status(400).json({ error: 'bad_uid' });
        const r = await pipe(s, [['HDEL', kS, uid], ['INCR', kV]]);
        return res.json({ ver: r[1] });
      }
      default:
        return res.status(400).json({ error: 'bad_op' });
    }
  } catch (e) {
    return res.status(e.status || 500).json({ error: String(e.message || e) });
  }
};
