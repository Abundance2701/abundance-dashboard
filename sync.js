/* Abundance dashboard — cloud sync for each tool's saved settings (stars, brokerage, favourites, your schemes…).
   Load it FIRST in <head>:  <script src="/sync.js"></script>
   How it works
   • The tools keep using localStorage exactly as before. This file watches writes to the keys in SYNC below,
     stamps each with the time, and sends them to /api/store (Supabase) a moment later.
   • On page load it fetches the cloud copy. Anything newer in the cloud is written into this browser and the
     page reloads once so the tool shows it. Anything newer here is sent up. Last edit wins, key by key.
   • Passcode: the same one as the Alert Editor / email (kept on each device in "pg_mailkey", never synced).
     Without it the tools work as before, on this device only; a small "☁ Sync off" button lets you enter it.
   • Not synced on purpose: passcodes, the Portfolio Generator's in-progress portfolio (client data, user's call),
     the Financial Planning Tool's own cloud switch, "already seen" news markers. */
(function () {
  'use strict';
  var SYNC = [
    'abundance_starred_funds_v1', 'abundance_brokerage_v1', 'abundance_fundselector_favorites_v1', 'abundance_review_targets_v1',
    'abundance_wb_v1', 'abundance_flow_v1', 'abundance_screener_favorites_v1',
    'ab_schemes', 'ab_cats', 'ab_cover_on_v2', 'pg_greet',
    'abundance-cat-overrides', 'abundance-fund-sort', 'abundance-redemption-sort',
    'pulse_filter', 'pulse_idx', 'pulse_lfilt', 'pulse_rng', 'pulse_view',
    'mt_step_v4', 'fp:sort', 'fp:offHide',
    'abundance_stock_notes_v1', 'abundance_stock_paper_v1', 'abundance_stock_prefs_v1'
  ];
  var PASS = 'pg_mailkey', META = '__sync_t', API = '/api/store';
  var isSynced = function (k) { return SYNC.indexOf(k) > -1; };
  var LS; try { LS = window.localStorage; LS.getItem('x'); } catch (e) { return; }   // storage blocked: nothing to do
  var P = Storage.prototype, rawSet = P.setItem, rawRemove = P.removeItem, rawGet = P.getItem;
  var meta = function () { try { return JSON.parse(rawGet.call(LS, META) || '{}') || {}; } catch (e) { return {}; } };
  var saveMeta = function (m) { try { rawSet.call(LS, META, JSON.stringify(m)); } catch (e) { } };
  var pass = function () { try { return rawGet.call(LS, PASS) || ''; } catch (e) { return ''; } };
  var dirty = {}, timer = null, state = 'idle', started = Date.now();

  // ---- watch the tools' own writes ----
  P.setItem = function (k, v) {
    var r = rawSet.apply(this, arguments);
    if (this === LS && isSynced(k)) { var m = meta(); m[k] = Date.now(); saveMeta(m); dirty[k] = 1; schedule(); }
    return r;
  };
  P.removeItem = function (k) {
    var r = rawRemove.apply(this, arguments);
    if (this === LS && isSynced(k)) { var m = meta(); m[k] = Date.now(); saveMeta(m); dirty[k] = 1; schedule(); }
    return r;
  };

  function schedule() { if (!pass()) return show(); clearTimeout(timer); timer = setTimeout(push, 1200); }

  function req(method, body) {
    return fetch(API, { method: method, headers: { 'Content-Type': 'application/json', 'x-abundance-key': pass() }, body: body ? JSON.stringify(body) : undefined, cache: 'no-store', keepalive: method === 'POST' })
      .then(function (r) { if (r.status === 401) { state = 'badpass'; show(); throw new Error('passcode'); } if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });
  }

  function push() {
    var keys = Object.keys(dirty); if (!keys.length || !pass()) return;
    dirty = {}; var m = meta(), set = {}, del = {};
    keys.forEach(function (k) { var v = rawGet.call(LS, k), t = m[k] || Date.now(); if (v === null) del[k] = t; else set[k] = { v: v, t: t }; });
    req('POST', { set: set, del: del }).then(function () { state = 'ok'; show(); })
      .catch(function () { keys.forEach(function (k) { dirty[k] = 1; }); if (state !== 'badpass') { state = 'offline'; show(); } });
  }

  function pull(firstLoad) {
    if (!pass()) { state = 'nopass'; show(); return; }
    req('GET').then(function (j) {
      var items = (j && j.items) || {}, m = meta(), changed = false, up = false;
      SYNC.forEach(function (k) {
        var cloud = items[k], localT = m[k] || 0, localV = rawGet.call(LS, k);
        if (cloud && cloud.t > localT) {                     // cloud is newer → take it
          if (cloud.del) { if (localV !== null) { rawRemove.call(LS, k); changed = true; } }
          else if (localV !== cloud.v) { rawSet.call(LS, k, cloud.v); changed = true; }
          m[k] = cloud.t;
        } else if (localV !== null && (!cloud || localT > cloud.t)) { // this device is newer, or the cloud has never seen it
          if (!m[k]) m[k] = Date.now(); dirty[k] = 1; up = true;
        }
      });
      saveMeta(m); state = 'ok'; show();
      if (up) push();
      if (changed) {
        if (firstLoad && Date.now() - started < 8000 && !sessionStorage.getItem('__sync_reloaded')) { sessionStorage.setItem('__sync_reloaded', '1'); location.reload(); }
        else note('Updated from another device. Refresh to see it.');
      } else sessionStorage.removeItem('__sync_reloaded');
    }).catch(function () { if (state !== 'badpass') { state = 'offline'; show(); } });
  }

  // ---- tiny status button: shown only when something needs you ----
  var btn = null;
  function show() {
    if (!document.body) { document.addEventListener('DOMContentLoaded', show, { once: true }); return; }
    var need = !pass() ? 'nopass' : state;
    var txt = need === 'nopass' ? '☁ Sync off: enter passcode' : need === 'badpass' ? '☁ Wrong passcode: tap to re-enter' : need === 'offline' ? '☁ Offline: will sync later' : need === 'ok' ? '☁ Synced' : '☁ Syncing…';
    var calm = need === 'ok' || need === 'idle';
    if (!btn) {
      btn = document.createElement('button'); btn.type = 'button'; btn.id = 'abSyncBtn';
      btn.style.cssText = 'position:fixed;right:12px;bottom:12px;z-index:99999;font:600 12px/1.2 Calibri,Arial,sans-serif;padding:7px 11px;border-radius:999px;border:1.5px solid #005826;background:#fff;color:#005826;box-shadow:0 2px 8px rgba(0,0,0,.12);cursor:pointer;display:none';
      var st = document.createElement('style'); st.textContent = '@media print{#abSyncBtn{display:none!important}}'; document.head.appendChild(st);
      btn.addEventListener('click', function () {
        if (state === 'offline' && pass()) { pull(false); return; }
        if (state === 'ok' && pass()) {
          if (!confirm('Your saved settings (stars, brokerage, favourites, your schemes…) are synced across your devices.\n\nChange the passcode on this device?')) { pull(false); return; }
        }
        var v = prompt('Dashboard passcode (the same one as the Alert Editor). It is saved on this device only.');
        if (v && v.trim()) { try { rawSet.call(LS, PASS, v.trim()); } catch (e) { } state = 'idle'; pull(true); }
      });
      document.body.appendChild(btn);
    }
    btn.textContent = txt; btn.style.display = txt ? '' : 'none';
    btn.style.opacity = calm ? '.7' : '1'; btn.style.fontSize = calm ? '11px' : '12px'; btn.style.padding = calm ? '4px 9px' : '7px 11px';
    btn.style.borderColor = calm ? '#9bbfa8' : '#005826';
    btn.title = calm ? 'Settings sync across your devices. Click to re-check or change the passcode.' : '';
  }
  function note(t) {
    if (!document.body) return;
    var n = document.createElement('div'); n.textContent = t;
    n.style.cssText = 'position:fixed;left:50%;bottom:16px;transform:translateX(-50%);z-index:99999;background:#005826;color:#fff;font:600 13px Calibri,Arial,sans-serif;padding:9px 14px;border-radius:10px;box-shadow:0 4px 14px rgba(0,0,0,.2)';
    document.body.appendChild(n); setTimeout(function () { n.remove(); }, 6000);
  }

  window.addEventListener('pagehide', function () { if (Object.keys(dirty).length) push(); });
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') push(); else pull(false); });
  window.AbundanceSync = { pull: function () { pull(false); }, push: push, keys: SYNC.slice() };
  pull(true);
})();
