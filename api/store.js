/* /api/store — private cloud storage for the dashboard tools' saved settings (Supabase).
   Needs Vercel env vars SUPABASE_URL and SUPABASE_SERVICE_KEY (the Supabase *secret* key; never sent to the browser).
   Passcode: the same TOOL_PASSCODE as the Alert Editor, sent in the "x-abundance-key" header.

   GET  ?health=1           → no passcode; says only whether each piece works (no data, no keys)
   GET  ?nseping=1          → no passcode; can this server reach NSE's MCP? (was /api/nse-ping; merged here because
                              the free Vercel plan allows only 12 server functions)
   GET                      → { items: { key: { v, t } } }  every saved setting
   POST { set: { key: { v, t } }, del: { key: t } }
                            → saves; a value only replaces the stored one if its time t is newer (last edit wins)

   Table (created once in Supabase's SQL editor):
     create table public.kv (k text primary key, v text, t bigint not null default 0, deleted boolean not null default false, updated_at timestamptz not null default now());
     alter table public.kv enable row level security;   -- no policies: only the secret key can read or write
     grant all on public.kv to service_role;             -- needed because new tables aren't auto-granted to the API */

const Z = require('./_zoho');

const URL_ = () => String(process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '').replace(/\/rest\/v1$/, '');
const KEY_ = () => String(process.env.SUPABASE_SERVICE_KEY || '').trim();
const MAX_KEYS = 400, MAX_VAL = 900000;

async function sb(path, init = {}) {
  const key = KEY_();
  const headers = { apikey: key, 'Content-Type': 'application/json', ...(init.headers || {}) };
  if (!key.startsWith('sb_')) headers.Authorization = 'Bearer ' + key;   // legacy JWT-style keys also want this
  const r = await fetch(URL_() + '/rest/v1/' + path, { ...init, headers });
  const text = await r.text();
  let j = null; try { j = text ? JSON.parse(text) : null; } catch (e) { }
  return { ok: r.ok, status: r.status, j, text };
}

async function health() {
  const out = { url_set: !!URL_(), key_set: !!KEY_(), passcode_set: !!process.env.TOOL_PASSCODE, reachable: false, key_ok: false, table_ok: false };
  if (!out.url_set || !out.key_set) return out;
  try {
    const r = await sb('kv?select=k&limit=1');
    out.reachable = true;
    const code0 = r.j && r.j.code;
    if (code0 === '42501') { out.key_ok = true; out.note = 'key works, but the table needs: grant all on public.kv to service_role;'; return out; }
    if (r.status === 401 || r.status === 403) { out.note = 'Supabase refused the secret key (' + (code0 || r.status) + ')'; return out; }
    out.key_ok = true;
    if (r.ok) { out.table_ok = true; return out; }
    const code = r.j && r.j.code;
    out.note = (code === 'PGRST205' || code === '42P01' || r.status === 404) ? 'table kv not created yet' : 'Supabase said ' + (code || r.status);
  } catch (e) { out.note = 'could not reach Supabase: ' + e.message; }
  return out;
}

async function nsePing() {
  const N = require('./_nsemcp'), out = {};
  for (const s of ['live', 'eod']) {
    const t0 = Date.now();
    try {
      const l = await N.listTools(s);
      out[s] = { ok: true, ms: Date.now() - t0, tools: (l.tools || []).map(t => t.name) };
      const t1 = Date.now();
      out[s].sample = s === 'live'
        ? await N.call('live', 'cm_get_live_indices', { group: 'broad', nameFilter: 'NIFTY 50' })
        : await N.call('eod', 'get_index_history', { indexName: 'Nifty 50', months: 1, endDate: 'today' });
      if (s === 'eod' && out[s].sample && Array.isArray(out[s].sample.data)) out[s].sample.data = out[s].sample.data.slice(0, 2);
      out[s].sampleMs = Date.now() - t1;
    } catch (e) { out[s] = { ok: false, ms: Date.now() - t0, error: String(e.message || e) }; }
  }
  return out;
}

module.exports = async (req, res) => {
  try {
    if (req.method === 'GET' && String((req.query && req.query.health) || '') === '1') return Z.reply(res, 200, await health());
    if (req.method === 'GET' && String((req.query && req.query.nseping) || '') === '1') return Z.reply(res, 200, await nsePing());
    if (!Z.passcodeOk(req)) return Z.reply(res, 401, { error: 'Passcode missing or wrong.' });
    if (!URL_() || !KEY_()) return Z.reply(res, 500, { error: 'Cloud storage is not set up in Vercel.' });

    if (req.method === 'GET') {
      const r = await sb('kv?select=k,v,t,deleted&limit=' + MAX_KEYS);
      if (!r.ok) return Z.reply(res, 502, { error: 'Supabase said ' + ((r.j && r.j.code) || r.status) });
      const items = {};
      for (const row of r.j || []) items[row.k] = row.deleted ? { del: true, t: Number(row.t) } : { v: row.v, t: Number(row.t) };
      return Z.reply(res, 200, { items });
    }

    if (req.method === 'POST') {
      const body = await Z.jsonBody(req);
      const set = body && typeof body.set === 'object' ? body.set : {}, del = body && typeof body.del === 'object' ? body.del : {};
      const keys = [...Object.keys(set), ...Object.keys(del)];
      if (!keys.length) return Z.reply(res, 200, { saved: 0 });
      if (keys.length > MAX_KEYS || keys.some(k => typeof k !== 'string' || !k || k.length > 120)) return Z.reply(res, 400, { error: 'Bad keys.' });
      // last edit wins: read stored times first, keep only newer changes
      const cur = await sb('kv?select=k,t&k=in.(' + keys.map(k => '"' + k.replace(/"/g, '\\"') + '"').join(',') + ')');
      if (!cur.ok) return Z.reply(res, 502, { error: 'Supabase said ' + ((cur.j && cur.j.code) || cur.status) });
      const stored = Object.fromEntries((cur.j || []).map(r => [r.k, Number(r.t)]));
      const rows = [], now = new Date().toISOString();
      for (const [k, o] of Object.entries(set)) {
        const v = String(o && o.v != null ? o.v : ''), t = Number(o && o.t) || Date.now();
        if (v.length > MAX_VAL) return Z.reply(res, 413, { error: 'Value too large for ' + k });
        if (!(k in stored) || t > stored[k]) rows.push({ k, v, t, deleted: false, updated_at: now });
      }
      for (const [k, tt] of Object.entries(del)) { const t = Number(tt) || Date.now(); if (!(k in stored) || t > stored[k]) rows.push({ k, v: null, t, deleted: true, updated_at: now }); }
      if (rows.length) {
        const w = await sb('kv?on_conflict=k', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify(rows) });
        if (!w.ok) return Z.reply(res, 502, { error: 'Supabase said ' + ((w.j && w.j.code) || w.status) });
      }
      return Z.reply(res, 200, { saved: rows.length, skipped: keys.length - rows.length });
    }
    return Z.reply(res, 405, { error: 'Use GET or POST.' });
  } catch (e) { return Z.reply(res, 500, { error: e.message }); }
};
