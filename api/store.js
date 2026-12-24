/* /api/store — private cloud storage for the dashboard tools' saved settings (Supabase).
   Needs Vercel env vars SUPABASE_URL and SUPABASE_SERVICE_KEY (the Supabase *secret* key; never sent to the browser).
   Passcode: the same TOOL_PASSCODE as the Alert Editor, sent in the "x-abundance-key" header.

   GET  ?health=1           → no passcode; says only whether each piece works (no data, no keys)
   GET  ?zoho=1             → no passcode; which permissions (scopes) the Zoho connection in Vercel has (no keys shown)
   GET  ?cron=1             → daily Vercel cron: keeps Supabase awake; on Sundays (or if the last backup is 7+ days old)
                              uploads a JSON backup of every saved setting to the WorkDrive folder below
   POST ?backup=1           → passcode; make a backup now
   GET  ?nseping=1          → no passcode; can this server reach NSE's MCP? (was /api/nse-ping; merged here because
                              the free Vercel plan allows only 12 server functions)
   GET                      → { items: { key: { v, t } } }  every saved setting
   GET  ?one=big_…          → { item: { v, t } }  one large data set (not included in the list above)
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

// ---- WorkDrive backup ----
const WD_FOLDER = () => String(process.env.WORKDRIVE_BACKUP_FOLDER || '').trim();
async function zohoScopes() {
  const out = { scopes: [] };
  for (const dc of ['in', 'com', 'eu', 'com.au']) {
    const body = new URLSearchParams({ refresh_token: Z.env('ZOHO_REFRESH_TOKEN'), client_id: Z.env('ZOHO_CLIENT_ID'), client_secret: Z.env('ZOHO_CLIENT_SECRET'), grant_type: 'refresh_token' });
    const r = await fetch(`https://accounts.zoho.${dc}/oauth/v2/token`, { method: 'POST', body });
    const j = await r.json().catch(() => ({}));
    if (j.access_token) { out.region = dc; out.scopes = String(j.scope || '').split(/[ ,]+/).filter(Boolean); return out; }
    if (j.error !== 'invalid_client') { out.error = j.error || r.status; return out; }
  }
  out.error = 'invalid_client'; return out;
}
async function backup(reason) {
  const folder = WD_FOLDER(); if (!folder) throw new Error('WORKDRIVE_BACKUP_FOLDER is not set in Vercel.');
  const r = await sb('kv?select=k,v,t,deleted,updated_at&k=not.like.big_*&limit=' + MAX_KEYS);
  if (!r.ok) throw new Error('Supabase said ' + ((r.j && r.j.code) || r.status));
  const day = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
  const file = JSON.stringify({ app: 'Abundance dashboard settings backup', made: new Date().toISOString(), reason, rows: r.j || [] }, null, 1);
  const tok = await Z.accessToken();
  const fd = new FormData();
  fd.append('filename', `Dashboard_Settings_Backup_${day}.json`); fd.append('parent_id', folder); fd.append('override-name-exist', 'true');
  fd.append('content', new Blob([file], { type: 'application/json' }), `Dashboard_Settings_Backup_${day}.json`);
  const u = await fetch(`${Z.urls().crm}/workdrive/api/v1/upload`, { method: 'POST', headers: { Authorization: `Zoho-oauthtoken ${tok}` }, body: fd });
  const uj = await u.json().catch(() => ({}));
  if (!u.ok) throw new Error('WorkDrive said ' + ((uj.errors && uj.errors[0] && (uj.errors[0].title || uj.errors[0].id)) || u.status) + (u.status === 401 || u.status === 403 ? ' (the Zoho connection needs the WorkDrive.files.CREATE permission)' : ''));
  await sb('kv?on_conflict=k', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify([{ k: '__backup_last', v: day, t: Date.now(), deleted: false, updated_at: new Date().toISOString() }]) });
  return { saved: `Dashboard_Settings_Backup_${day}.json`, rows: (r.j || []).length, bytes: file.length };
}
async function cron() {
  const h = await health(); const out = { health: h };
  if (!h.table_ok || !WD_FOLDER()) return out;
  const last = await sb('kv?select=v&k=eq.__backup_last');
  const lastDay = last.ok && last.j && last.j[0] ? last.j[0].v : '';
  const now = new Date(Date.now() + 5.5 * 3600e3), sunday = now.getUTCDay() === 0;
  const age = lastDay ? (now - new Date(lastDay + 'T00:00:00Z')) / 864e5 : 999;
  if ((sunday && age >= 1) || age >= 7) { try { out.backup = await backup('weekly'); } catch (e) { out.backup_error = e.message; } }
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
    if (req.method === 'GET' && String((req.query && req.query.zoho) || '') === '1') return Z.reply(res, 200, await zohoScopes());
    if (req.method === 'GET' && String((req.query && req.query.cron) || '') === '1') return Z.reply(res, 200, await cron());
    if (!Z.passcodeOk(req)) return Z.reply(res, 401, { error: 'Passcode missing or wrong.' });
    if (!URL_() || !KEY_()) return Z.reply(res, 500, { error: 'Cloud storage is not set up in Vercel.' });

    // Large data sets (keys starting "big_", e.g. the Stock Shortlist's data) are fetched one at a time and never sent
    // with everyone's settings or included in the weekly backup: they can be rebuilt by their own job.
    const one = req.method === 'GET' ? String((req.query && req.query.one) || '') : '';
    if (one) {
      if (!/^big_[a-z0-9_]{1,60}$/.test(one)) return Z.reply(res, 400, { error: 'Bad key.' });
      const r = await sb('kv?select=v,t&deleted=is.false&k=eq.' + one);
      if (!r.ok) return Z.reply(res, 502, { error: 'Supabase said ' + ((r.j && r.j.code) || r.status) });
      const row = (r.j || [])[0];
      return Z.reply(res, 200, { item: row ? { v: row.v, t: Number(row.t) } : null });
    }
    if (req.method === 'GET') {
      const r = await sb('kv?select=k,v,t,deleted&k=not.like.big_*&limit=' + MAX_KEYS);
      if (!r.ok) return Z.reply(res, 502, { error: 'Supabase said ' + ((r.j && r.j.code) || r.status) });
      const items = {};
      for (const row of r.j || []) if (!String(row.k).startsWith('__')) items[row.k] = row.deleted ? { del: true, t: Number(row.t) } : { v: row.v, t: Number(row.t) };
      return Z.reply(res, 200, { items });
    }

    if (req.method === 'POST' && String((req.query && req.query.backup) || '') === '1') {
      try { return Z.reply(res, 200, await backup('manual')); } catch (e) { return Z.reply(res, 502, { error: e.message }); }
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
