// Serveur de parties Flamme Rouge : stocke chaque partie et ses joueurs dans Upstash Redis.
// Variables d'environnement ajoutées par l'intégration Upstash de Vercel :
// KV_REST_API_URL / KV_REST_API_TOKEN (ou UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN).
const TTL = 60 * 60 * 24 * 14; // une partie est effacée 14 jours après sa dernière modification
const MAX = 400000;
const BUG_TTL = 60 * 60 * 24 * 3; // un signalement de bug est effacé au bout de 3 jours // taille maximale d'une partie en caractères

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

// ---- Studio de création de parcours ----
// fr:c:<uid> : parcours d'un joueur · fr:subs : propositions (<uid>|<cid>) · fr:bank : banque validée
// ADMIN_CODE : code secret de l'administrateur, à définir dans les variables d'environnement Vercel.
const COURSE_OPS = new Set(['bugSend', 'bugList', 'bugDel', 'courseLists', 'courseSet', 'courseDel', 'subSend', 'adminCheck', 'subList', 'subStatus', 'bankSet', 'bankDel']);
const bad = (m, st) => Object.assign(new Error(m), { status: st || 400 });
const okUid = (x) => /^[A-Za-z0-9_\-~:@+]{1,80}$/.test(String(x || ''));
const okCid = (x) => /^[a-z0-9]{1,40}$/.test(String(x || ''));
const hmap = (h) => {
  const o = {};
  if (Array.isArray(h)) for (let i = 0; i < h.length; i += 2) o[h[i]] = parse(h[i + 1]);
  else if (h && typeof h === 'object') for (const k in h) o[k] = parse(h[k]);
  return o;
};
const course = (v) => {
  if (!v || typeof v !== 'object' || !Array.isArray(v.segs) || v.segs.length > 200) throw bad('bad_course');
  const segs = v.segs.map((x) => ({ t: String(x && x.t), n: Math.max(1, Math.min(150, (x && x.n) | 0)), w: [1, 2, 3].includes(+(x && x.w)) ? +x.w : 2 }))
    .filter((x) => /^[.^v#s]$/.test(x.t));
  if (!segs.length) throw bad('bad_course');
  return { name: String(v.name || '').trim().slice(0, 40) || 'Étape sans nom', segs, summit: !!v.summit, t: Date.now() };
};
async function courseOp(s, b) {
  const admin = () => { if (!process.env.ADMIN_CODE || String(b.admin || '') !== process.env.ADMIN_CODE) throw bad('not_admin', 403); };
  const uid = String(b.uid || ''), cid = String(b.cid || '');
  switch (b.op) {
    // ---- Signalements de bugs : gardés 3 jours (fr:bugs = index par date, fr:bug:<id> = rapport) ----
    case 'bugSend': {
      const v = JSON.stringify(b.value || null);
      if (!b.value || typeof b.value !== 'object' || v.length > 150000) throw bad('bad_value');
      const now = Date.now(), id = now.toString(36) + Math.random().toString(36).slice(2, 6);
      await pipe(s, [['SET', 'fr:bug:' + id, v, 'EX', BUG_TTL], ['ZADD', 'fr:bugs', now, id],
        ['ZREMRANGEBYSCORE', 'fr:bugs', 0, now - BUG_TTL * 1000], ['ZREMRANGEBYRANK', 'fr:bugs', 0, -301]]);
      return { ok: true, id };
    }
    case 'bugList': {
      admin();
      const now = Date.now();
      const [ids] = await pipe(s, [['ZRANGEBYSCORE', 'fr:bugs', now - BUG_TTL * 1000, '+inf']]);
      if (!ids || !ids.length) return { items: [] };
      const [vals] = await pipe(s, [['MGET', ...ids.map((i) => 'fr:bug:' + i)]]);
      return { items: ids.map((id, i) => { const o = parse(vals[i]); return o ? Object.assign({ id }, o) : null; }).filter(Boolean).reverse() };
    }
    case 'bugDel': {
      admin();
      const id = String(b.id || '');
      if (!/^[a-z0-9]{1,30}$/.test(id)) throw bad('bad_id');
      await pipe(s, [['ZREM', 'fr:bugs', id], ['DEL', 'fr:bug:' + id]]);
      return { ok: true };
    }
    case 'adminCheck': return { ok: !!process.env.ADMIN_CODE && String(b.admin || '') === process.env.ADMIN_CODE };
    case 'courseLists': {
      if (!okUid(uid)) throw bad('bad_uid');
      const [m, bk, sb] = await pipe(s, [['HGETALL', 'fr:c:' + uid], ['HGETALL', 'fr:bank'], ['HGETALL', 'fr:subs']]);
      const mine = Object.entries(hmap(m)).filter(([, v]) => v).map(([id, v]) => Object.assign({ id }, v));
      const bank = Object.entries(hmap(bk)).filter(([, v]) => v).map(([id, v]) => ({ id, name: v.name, segs: v.segs, summit: v.summit, t: v.t }));
      const status = {};
      for (const [k, v] of Object.entries(hmap(sb))) if (v && k.startsWith(uid + '|')) status[k.slice(uid.length + 1)] = { status: v.status };
      return { mine, bank, status };
    }
    case 'courseSet': {
      if (!okUid(uid) || !okCid(cid)) throw bad('bad_id');
      await pipe(s, [['HSET', 'fr:c:' + uid, cid, JSON.stringify(course(b.value))]]);
      return { ok: true };
    }
    case 'courseDel': {
      if (!okUid(uid) || !okCid(cid)) throw bad('bad_id');
      await pipe(s, [['HDEL', 'fr:c:' + uid, cid]]);
      return { ok: true };
    }
    case 'subSend': {
      if (!okUid(uid) || !okCid(cid)) throw bad('bad_id');
      const v = Object.assign(course(b.value), { author: uid, cid, pseudo: String(b.pseudo || '').trim().slice(0, 24), msg: String(b.msg || '').slice(0, 400), status: 'pending' });
      await pipe(s, [['HSET', 'fr:subs', uid + '|' + cid, JSON.stringify(v)]]);
      return { ok: true };
    }
    case 'subList': {
      admin();
      const [sb] = await pipe(s, [['HGETALL', 'fr:subs']]);
      return { items: Object.entries(hmap(sb)).filter(([, v]) => v).map(([key, v]) => Object.assign({ key }, v)) };
    }
    case 'subStatus': {
      admin();
      const key = String(b.key || '');
      if (!['approved', 'rejected', 'pending'].includes(b.status)) throw bad('bad_status');
      const [v] = await pipe(s, [['HGET', 'fr:subs', key]]);
      const o = parse(v);
      if (!o) throw bad('not_found', 404);
      o.status = b.status;
      if (b.name) o.name = String(b.name).slice(0, 40);
      await pipe(s, [['HSET', 'fr:subs', key, JSON.stringify(o)]]);
      return { ok: true };
    }
    case 'bankSet': {
      admin();
      if (!okCid(cid)) throw bad('bad_id');
      await pipe(s, [['HSET', 'fr:bank', cid, JSON.stringify(Object.assign(course(b.value), { by: String(b.by || '').slice(0, 24) }))]]);
      return { ok: true };
    }
    case 'bankDel': {
      admin();
      if (!okCid(cid)) throw bad('bad_id');
      await pipe(s, [['HDEL', 'fr:bank', cid]]);
      return { ok: true };
    }
  }
  throw bad('bad_op');
}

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
  if (COURSE_OPS.has(b.op)) {
    try { return res.json(await courseOp(s, b)); }
    catch (e) { return res.status(e.status || 500).json({ error: String(e.message || e) }); }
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
