"""Stock Shortlist data job. Runs in GitHub Actions.
Sources: DalalOS (company filings: financial ratios, ownership, pledges, promoter trades) and Yahoo Finance
(split-adjusted prices, plus a second reading of debt, net worth and cash flow).
The repository is PUBLIC and DalalOS data may not be shown publicly, so nothing readable is ever written here:
the result is either posted to the dashboard's passcode-protected store, or encrypted (STOCK_OUT=encrypt, test only).
Never prints keys or data, only counts and credits."""
import datetime as dt, json, os, subprocess, sys, time, urllib.error, urllib.request

B = 'https://mcp.dalalos.in/v1'
KEY = os.environ['DALALOS_KEY'].strip()
INDEX = 'NIFTY 500'
credits = 0
log = {'run': dt.datetime.now(dt.timezone.utc).isoformat(timespec='seconds'), 'notes': []}

COLS = {
 'a': ['pe', 'pb', 'historical_pe_median_5y', 'historical_pb_median_5y', 'industry_pe_ex_self', 'roe', 'roa', 'roce', 'roce_weighted_avg_3y',
       'roe_weighted_avg_3y', 'debt_to_equity', 'interest_coverage', 'total_debt_latest', 'equity_latest', 'total_assets_latest',
       'piotroski_f_score', 'crar', 'dividend_yield', 'pe_ex_exceptional', 'price_to_fcf_3y_avg'],
 'b': ['revenue_cagr_3y', 'revenue_cagr_5y', 'net_income_cagr_3y', 'net_income_cagr_5y', 'sales_growth_ttm', 'profit_growth_ttm',
       'quarterly_revenue_growth_yoy', 'quarterly_net_income_growth_yoy', 'profit_after_tax_last_year', 'profit_after_tax_preceding_year',
       'operating_cash_flow_last_year', 'operating_cash_flow_preceding_year', 'ebit_margin_ex_other_income', 'net_margin', 'sales_ttm',
       'eps_ttm', 'profit_after_tax_ttm', 'total_debt_3y_back', 'num_shareholders_change_qoq', 'public_holding_change_qoq'],
 'c': ['price', 'sma_50', 'sma_200', 'rsi_14', 'return_1m', 'return_3m', 'return_6m', 'return_1y', 'return_cagr_3y', 'week52_high', 'week52_low',
       'avg_traded_value_20d', 'beta_1y', 'promoter_pct', 'pledged_pct', 'promoter_holding_change_qoq', 'fii_holding_change_qoq',
       'dii_holding_change_qoq', 'return_cagr_5y', 'volume_ratio_20d'],
}

def req(path, body=None, tries=3):
    global credits
    h = {'Authorization': 'Bearer ' + KEY, 'Accept': 'application/json', 'User-Agent': 'abundance-dashboard/1'}
    data = None
    if body is not None: data = json.dumps(body).encode(); h['Content-Type'] = 'application/json'
    for i in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(B + path, data=data, headers=h), timeout=90) as r:
                credits += int(r.headers.get('X-DalalOS-Credits-Charged') or 0)
                return json.loads(r.read())
        except urllib.error.HTTPError as e:
            try: j = json.loads(e.read())
            except Exception: j = {}
            msg = f"{path.split('?')[0]} {e.code} {j.get('reason_code')} {str(j.get('error'))[:300]}"
            if e.code in (429, 500, 502, 503) and i < tries - 1: time.sleep(12 * (i + 1)); continue
            raise RuntimeError(msg)
        except OSError as e:
            if i < tries - 1: time.sleep(8); continue
            raise RuntimeError(f'{path} {e!r}'[:200])

def screen(cols, scope, limit_pages=8):
    rows, off, snap, labels = {}, 0, None, None
    for _ in range(limit_pages):
        body = {'query': 'market_cap > 0', 'dialect': 'dalalos', 'scope': scope, 'columns': cols, 'limit': 100, 'offset': off}
        if snap is not None: body['snapshot_id'] = snap
        d = req('/screen/query', body)['data']
        labels = [c['id'] for c in d['columns']]
        pg = d.get('pagination') or {}; snap = pg.get('snapshot_id', (d.get('snapshot') or {}).get('id'))
        for r in d['results']:
            o = rows.setdefault(r['isin'], {'isin': r['isin'], 's': r.get('nse_symbol'), 'n': r.get('name'), 'sector': r.get('sector'), 'type': r.get('company_type'), 'mcap': r.get('market_cap')})
            cv = r.get('columns') or {}
            for name, cid in zip(cols, labels): o[name] = cv.get(cid)
            if r.get('cautions'): o['cautions'] = r['cautions']
        got = len(d['results']); off += got
        if got == 0 or off >= (d.get('total_matched') or d.get('match_count') or 0): break
        time.sleep(1.2)
    return rows, d

def dalal():
    out = {}
    for k, cols in COLS.items():
        use = list(cols)
        for attempt in range(6):
            try: rows, meta = screen(use, {'index': INDEX}); break
            except RuntimeError as e:
                bad = [c for c in use if f"'{c}'" in str(e)]
                if '400' in str(e) and bad: log['notes'].append(f'dropped {bad}'); use = [c for c in use if c not in bad]; continue
                raise
        for i, r in rows.items(): out.setdefault(i, {}).update(r)
        log[f'rows_{k}'] = len(rows)
    log['dalal_as_of'] = (meta.get('snapshot') or {}).get('computed_at') or meta.get('as_of')
    return out

def bank_npa(D):
    """Latest quarter's gross and net NPA per bank (1 credit each), so this runs once a month, not every time."""
    out = {}
    for r in D:
        if r.get('type') != 'bank' or not r.get('s'): continue
        try:
            q = req(f"/stocks/{urllib.request.quote(r['s'], safe='')}/financials?period_type=quarterly&limit=1&fields=asset_quality,capital_adequacy")['data']['periods'][0]
            a = q.get('asset_quality') or {}
            out[r['isin']] = {'q': q.get('period_end'), 'gnpa': a.get('gross_npa_pct'), 'nnpa': a.get('net_npa_pct')}
        except (RuntimeError, IndexError, KeyError) as e: log['notes'].append('npa ' + r['s'] + ' ' + str(e)[:80])
        time.sleep(.8)
    log['bank_npa'] = len(out); return out

def insiders(days=90):
    rows, cur = [], None
    for _ in range(8):
        q = f'/insider-trades?days={days}&side=trades&category=promoters&min_value_inr=1000000&limit=500' + (f'&cursor={cur}' if cur else '')
        d = req(q)['data']; rows += d['results']; cur = d.get('next_cursor')
        if not d.get('has_more') or not cur: break
    log['insider_rows'] = len(rows); return rows

def yahoo(syms):
    import yfinance as yf, pandas as pd
    px = {}
    names = [s + '.NS' for s in syms] + ['^CRSLDX', '^NSEI']
    for a in range(0, len(names), 60):
        df = yf.download(names[a:a + 60], period='5y', interval='1d', auto_adjust=True, progress=False, group_by='ticker', threads=True)
        for n in names[a:a + 60]:
            try: c = df[n]['Close'].dropna()
            except Exception: continue
            if len(c) < 30: continue
            last = float(c.iloc[-1]); W = c[-252:]
            ago = lambda k: float(last / c.iloc[-1 - k] - 1) if len(c) > k else None
            dd = float((c / c.cummax() - 1).min())
            wk = c.resample('W-FRI').last().dropna()[-105:]
            px[n.replace('.NS', '')] = {'d': str(c.index[-1])[:10], 'px': round(last, 2), 'n': len(c), 'r1m': ago(21), 'r3m': ago(63), 'r6m': ago(126), 'r1y': ago(251),
                'r3y': ago(755), 'sma50': float(c[-50:].mean()) if len(c) >= 50 else None, 'sma200': float(c[-200:].mean()) if len(c) >= 200 else None,
                'sma200_1m': float(c[-221:-21].mean()) if len(c) >= 221 else None, 'hi52': float(W.max()), 'dd5y': dd,
                'vol': float(c.pct_change()[-252:].std() * 252 ** .5), 'w': [round(float(v), 2) for v in wk]}
    log['yahoo_prices'] = len(px)
    from concurrent.futures import ThreadPoolExecutor
    def one(s):
        for i in range(2):
            try:
                t = yf.Ticker(s + '.NS'); b, c, inc = t.balance_sheet, t.cashflow, t.income_stmt
                g = lambda df, k: [None if v != v else float(v) for v in df.loc[k]][:4] if k in df.index else None
                return s, {'yr': [str(x)[:10] for x in b.columns][:4], 'debt': g(b, 'Total Debt'), 'eq': g(b, 'Stockholders Equity'), 'ocf': g(c, 'Operating Cash Flow'),
                           'capex': g(c, 'Capital Expenditure'), 'ni': g(inc, 'Net Income'), 'rev': g(inc, 'Total Revenue'), 'fcols': [str(x)[:10] for x in inc.columns][:4]}
            except Exception: time.sleep(3)
        return s, None
    with ThreadPoolExecutor(4) as ex: fin = dict(ex.map(one, syms))
    log['yahoo_fin'] = sum(1 for v in fin.values() if v and v['debt'])
    return px, fin

def main():
    D = [dict(zip(('isin','s','type'),x)) for x in [('INE040A01034', 'HDFCBANK', 'bank'), ('INE090A01021', 'ICICIBANK', 'bank'), ('INE062A01020', 'SBIN', 'bank'), ('INE237A01036', 'KOTAKBANK', 'bank'), ('INE238A01034', 'AXISBANK', 'bank'), ('INE160A01022', 'PNB', 'bank'), ('INE028A01039', 'BANKBARODA', 'bank'), ('INE692A01016', 'UNIONBANK', 'bank'), ('INE562A01011', 'INDIANB', 'bank'), ('INE476A01022', 'CANBK', 'bank'), ('INE171A01029', 'FEDERALBNK', 'bank'), ('INE008A01015', 'IDBI', 'bank'), ('INE095A01012', 'INDUSINDBK', 'bank'), ('INE084A01016', 'BANKINDIA', 'bank'), ('INE949L01017', 'AUBANK', 'bank'), ('INE092T01019', 'IDFCFIRSTB', 'bank'), ('INE457A01014', 'MAHABANK', 'bank'), ('INE976G01028', 'RBLBANK', 'bank'), ('INE528G01035', 'YESBANK', 'bank'), ('INE565A01014', 'IOB', 'bank'), ('INE036D01028', 'KARURVYSYA', 'bank'), ('INE483A01010', 'CENTRALBK', 'bank'), ('INE691A01018', 'UCOBANK', 'bank'), ('INE545U01014', 'BANDHANBNK', 'bank'), ('INE491A01021', 'CUB', 'bank'), ('INE168A01041', 'J&KBANK', 'bank')]]
    npa = bank_npa(D); log['credits'] = credits
    blob = json.dumps(npa)
    if os.environ.get('STOCK_OUT') == 'encrypt':
        open('/tmp/raw.json', 'w').write(blob)
        subprocess.run('gzip -9 -f /tmp/raw.json && openssl rand -hex 32 > /tmp/k && openssl enc -aes-256-cbc -pbkdf2 -in /tmp/raw.json.gz -out data/_test.enc -pass file:/tmp/k'
                       ' && openssl pkeyutl -encrypt -pubin -inkey scripts/_test_pub.pem -in /tmp/k -out data/_test.key', shell=True, check=True)
    json.dump(log, open('data/_test_log.json', 'w'), indent=1)

try: main()
except Exception as e:
    log['credits'] = credits; log['error'] = str(e)[:500]; json.dump(log, open('data/_test_log.json', 'w'), indent=1)
