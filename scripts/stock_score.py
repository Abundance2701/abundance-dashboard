"""Turns raw figures into the Stock Shortlist's scores. Pure arithmetic, no network. Every rule is listed in the tool's
"How it works" tab: change both together. A missing figure stays missing (never guessed or set to zero)."""
import json

GROUPS = {   # AMFI industry name -> sector-guide id
 'banks': ['Banks'], 'lenders': ['Finance'], 'capmkt': ['Capital Markets', 'Financial Technology (Fintech)'], 'insurance': ['Insurance'],
 'pharma': ['Pharmaceuticals & Biotechnology'], 'hospitals': ['Healthcare Services', 'Healthcare Equipment & Supplies'],
 'auto': ['Automobiles', 'Auto Components', 'Agricultural, Commercial & Construction Vehicles'],
 'capgoods': ['Industrial Products', 'Electrical Equipment', 'Industrial Manufacturing', 'Other Electrical Equipment'],
 'defence': ['Aerospace & Defense'], 'power': ['Power'], 'chem': ['Chemicals & Petrochemicals', 'Fertilizers & Agrochemicals'],
 'it': ['IT - Software', 'IT - Services', 'IT - Hardware', 'Commercial Services & Supplies'],
 'fmcg': ['Agricultural Food & Other Products', 'Personal Products', 'Food Products', 'Beverages', 'Diversified FMCG', 'Cigarettes & Tobacco Products', 'Household Products'],
 'consumer': ['Consumer Durables', 'Retailing', 'Leisure Services', 'Entertainment', 'Media', 'Other Consumer Services', 'Printing & Publication'],
 'textiles': ['Textiles & Apparels'], 'infra': ['Construction', 'Transport Infrastructure', 'Transport Services'],
 'cement': ['Cement & Cement Products', 'Other Construction Materials'], 'realty': ['Realty'],
 'metals': ['Ferrous Metals', 'Non - Ferrous Metals', 'Diversified Metals', 'Minerals & Mining', 'Metals & Minerals Trading', 'Consumable Fuels'],
 'oilgas': ['Petroleum Products', 'Oil', 'Gas'], 'telecom': ['Telecom - Services', 'Telecom - Equipment & Accessories'], 'other': ['Diversified']}
IND2G = {i: g for g, l in GROUPS.items() for i in l}
CYCLICAL = {'metals', 'cement', 'oilgas', 'chem', 'realty', 'auto'}
FIXED = {'BOSCHLTD': ('Auto Components', 'L'), 'EMBASSY': ('Realty', 'M'), 'BAGMANE': ('Realty', 'S'), 'BIRET': ('Realty', 'S')}
MARKET = {'market', 'open market', 'open market purchases', 'open market sale', 'market purchase', 'market sale'}

OWNS_LENDER = {'GRASIM', 'GODREJIND', 'ASHOKLEY', 'M&M', 'TVSMOTOR', 'LT', 'BAJAJ-AUTO', 'KIRLOSENG'}   # group accounts include a loan book
HOLDCO = {'BAJAJHLDNG', 'TATAINVEST', 'MFSL', 'BAJAJFINSV', 'CHOLAHLDNG'}                                # value comes from shares they own

def scale(x, lo, hi):
    """0 at lo, 100 at hi, straight line between, clipped. lo may be above hi (then lower is better)."""
    if x is None: return None
    return round(max(0.0, min(100.0, (x - lo) / (hi - lo) * 100)), 1)

def blend(parts):
    """parts: [(weight, score or None)]. Weighted average of what is available; None if under half the weight is available."""
    have = [(w, s) for w, s in parts if s is not None]
    tot = sum(w for w, _ in parts)
    return round(sum(w * s for w, s in have) / sum(w for w, _ in have), 1) if have and sum(w for w, _ in have) >= tot / 2 else None

def ratio(a, b): return a / b if a is not None and b not in (None, 0) else None

def build(raw, npa, flows, holdings):
    ind = {h[0]: (h[2], h[3]) for h in holdings['stocks']}
    fl = {f['isin']: f for f in flows['stocks']}
    trades, untyped, seen = {}, {}, set()
    for t in raw['insiders']:
        if not t.get('isin'): continue
        key = tuple(t.get(k) for k in ('isin', 'person_name', 'side', 'shares', 'value_inr', 'trade_from', 'trade_to', 'mode'))
        if key in seen: continue
        seen.add(key)
        if not t.get('mode') and not t.get('own_account_transfer') and t.get('value_inr') and t.get('side') in ('buy', 'sell'):
            untyped.setdefault(t['isin'], {'buy': 0.0, 'sell': 0.0})[t['side']] += t['value_inr']
        if str(t.get('mode') or '').strip().lower() in MARKET and not t.get('own_account_transfer') and t.get('value_inr') and t.get('side') in ('buy', 'sell'):
            trades.setdefault(t['isin'], {'buy': 0.0, 'sell': 0.0})[t['side']] += t['value_inr']
    N = raw['px'].get('^CRSLDX') or {}
    out, failed = [], 0
    for r in raw['stocks']:
        if not r.get('s') or not r.get('isin'): failed += 1; continue
        r['n'] = r.get('n') or r['s']
        try: out.append(one(r, raw, npa, ind, fl, trades, untyped, N))
        except (TypeError, ValueError, ZeroDivisionError, KeyError, IndexError) as e: failed += 1; print('one company could not be scored:', type(e).__name__)
    if failed > 10: raise RuntimeError(f'{failed} companies could not be scored')
    return {'v': 1, 'asof': N.get('d'), 'run': raw['log']['run'], 'filings': raw['log'].get('dalal_as_of'), 'flows': flows.get('cur'),
            'n500': {k: N.get(k) for k in ('px', 'r6m', 'r1y')}, 'stocks': out}

def one(r, raw, npa, ind, fl, trades, untyped, N):
    s, isin, typ = r['s'], r['isin'], r['type']
    p, y, f = raw['px'].get(s) or {}, raw['yfin'].get(s) or {}, fl.get(isin)
    industry, cap = ind.get(isin) or FIXED.get(s) or ('Other', 'S')
    g = IND2G.get(industry, 'other')
    fee = typ == 'nbfc' and g == 'capmkt' or typ == 'general' and (g == 'capmkt' or r.get('sector') == 'Financial Services')     # fund houses, brokers, exchanges: registered as finance companies but not lenders
    lender, fin = typ in ('bank', 'nbfc') and not fee, r.get('sector') == 'Financial Services' or fee or s in OWNS_LENDER
    flags, out_, ns = [], [], []
    M = {}                                    # measure id -> [value, score]
    def put(k, v, sc): M[k] = [None if v is None else round(v, 4), sc]; return sc
    price = p.get('px') or r.get('price')
    # Yahoo sometimes repeats a year or reports in dollars: drop what cannot be trusted
    yn, dn = (y.get('ni') or [None])[0], r.get('profit_after_tax_last_year')
    rv = y.get('rev') or []
    if any(a and a == b for a, b in zip(rv, rv[1:])): y = {**y, 'rev': [], 'ni': [], 'ocf': []}; yn = None
    usd = bool(yn and dn and 0 < yn / dn < .03)
    # Price series broken by a demerger or an unadjusted bonus
    w = p.get('w') or []
    drop = min((b / a - 1 for a, b in zip(w, w[1:]) if a and b), default=0)
    a1, b1 = p.get('r1y'), r.get('return_1y')
    clash = a1 is not None and b1 is not None and b1 > -1 and not 1 / 1.2 < (1 + a1) / (1 + b1) < 1.2
    h1, h2 = p.get('hi52'), r.get('week52_high')
    clash = clash and (drop < -.25 or bool(h1 and h2 and not 1 / 1.15 < h1 / h2 < 1.15))      # a date offset alone is not a break
    c3, a3 = r.get('return_cagr_3y'), p.get('r3y')
    older = a3 is not None and c3 is not None and c3 > -1 and not .5 < (1 + a3) / (1 + c3) ** 3 < 2   # break older than the 2-year weekly series
    a5, c5 = p.get('r5y'), r.get('return_cagr_5y')
    older5 = a5 is not None and c5 is not None and c5 > -1 and not .4 < (1 + a5) / (1 + c5) ** 5 < 2.5
    split = drop < -.30 and b1 is None and (p.get('n') or 0) > 260
    if clash:                                 # use DalalOS's own adjusted figures instead
        p = {**p, 'px': r.get('price'), 'sma50': r.get('sma_50'), 'sma200': r.get('sma_200'), 'sma200_1m': None, 'r6m': r.get('return_6m'), 'r1y': b1}
        flags.append(['i', 'Yahoo has not adjusted this price history properly, so the trend uses DalalOS figures and no chart is shown.'])
    if clash or split or older or drop < -.35: p = {**p, 'dd5y': None, 'r3y': None}
    elif older5: p = {**p, 'dd5y': None}
    if clash or split: p = {**p, 'w': [], 'hi52': None}

    # ---- 1. Quality ----
    de = r.get('debt_to_equity')
    yde = ratio((y.get('debt') or [None])[0], (y.get('eq') or [None])[0])
    if yde is not None and yde < 0: yde = None
    if lender:
        roe = r.get('roe_weighted_avg_3y') if r.get('roe_weighted_avg_3y') is not None else r.get('roe')
        parts = [(35, put('roa', r.get('roa'), scale(r.get('roa'), .005, .018) if typ == 'bank' else scale(r.get('roa'), .01, .04))),
                 (30, put('roe', roe, scale(roe, .08, .20))), (15, put('crar', r.get('crar'), scale(r.get('crar'), 13, 20)))]
        b = npa.get(isin) or {}
        if typ == 'bank':
            parts.append((20, put('nnpa', b.get('nnpa'), scale(b.get('nnpa'), 1.5, .2))))
            M['gnpa'] = [b.get('gnpa'), None]
            if (b.get('nnpa') or 0) > 2: out_.append(f"Net bad loans are {b['nnpa']}%, above the 2% limit")
        else: flags.append(['i', 'Bad-loan figures are not in the data for non-bank lenders. Check the latest results.'])
    elif fee:
        roe = r.get('roe_weighted_avg_3y') if r.get('roe_weighted_avg_3y') is not None else r.get('roe')
        parts = [(100, put('roe', roe, scale(roe, .08, .25)))]
        flags.append(['i', 'Quality rests on ROE alone, because cash flow and debt mean little for this kind of business.'])
    else:
        roce = r.get('roce_weighted_avg_3y') if r.get('roce_weighted_avg_3y') is not None else r.get('roce')
        ocf = [v for v in (y.get('ocf') or []) if v is not None][:3]; ni = [v for v in (y.get('ni') or []) if v is not None][:3]
        n = min(len(ocf), len(ni)); conv = None
        if n >= 2 and sum(ni[:n]) > 0: conv = sum(ocf[:n]) / sum(ni[:n])
        elif all(r.get(k) is not None for k in ('operating_cash_flow_last_year', 'operating_cash_flow_preceding_year', 'profit_after_tax_last_year', 'profit_after_tax_preceding_year')):
            pp = r['profit_after_tax_last_year'] + r['profit_after_tax_preceding_year']
            if pp > 0: conv = (r['operating_cash_flow_last_year'] + r['operating_cash_flow_preceding_year']) / pp
        parts = [(40, put('roce', roce, scale(roce, .08, .25)))]
        if s in OWNS_LENDER:
            roe = r.get('roe_weighted_avg_3y') if r.get('roe_weighted_avg_3y') is not None else r.get('roe')
            M.pop('roce'); parts = [(100, put('roe', roe, scale(roe, .08, .25)))]
        if s in OWNS_LENDER: flags.append(['w', 'It also owns a lending business, so its group debt and cash flow cannot be judged here. Quality rests on ROE alone.'])
        if not fin:
            worst = max([x for x in (de, yde) if x is not None], default=None)
            if de is not None and yde is not None and abs(de - yde) > .25:
                flags.append(['w', f'Check debt: our two sources differ ({de:.1f}x and {yde:.1f}x of net worth), often because of leases. The higher one is used.'])
            ic = r.get('interest_coverage')
            parts += [(30, put('conv', conv, scale(conv, .4, 1.0))), (20, put('de', worst, scale(worst, 1.5, .2))), (10, put('ic', ic, scale(ic, 2, 8)))]
            if worst is not None and worst > 1: flags.append(['w', f'High debt: {worst:.1f}x net worth'])
            if ic is not None and ic < 1.5: out_.append('Its core business lost money, so it cannot cover its interest' if ic < 0 else f'Profit covers interest only {ic:.1f} times')
            if n >= 3 and sum(ocf) <= 0: out_.append('Has not generated cash from its business over 3 years')
    Q = blend(parts)

    # ---- 2. Growth ----
    rc, pc, pt = r.get('revenue_cagr_3y'), r.get('net_income_cagr_3y'), r.get('profit_growth_ttm')
    fc, yr, yni = y.get('fcols') or [], y.get('rev') or [], y.get('ni') or []
    if len(fc) == 4 and fc[0][4:] == fc[3][4:] and int(fc[0][:4]) - int(fc[3][:4]) == 3:      # exactly 3 years apart: Yahoo can fill a gap
        fill = []
        cg = lambda l: (l[0] / l[3]) ** (1 / 3) - 1 if len(l) == 4 and l[0] and l[3] and l[0] > 0 and l[3] > 0 else None
        for nm, dv, yv in (('sales', rc, cg(yr)), ('profit', pc, cg(yni))):
            if dv is not None and yv is not None and abs(dv - yv) > .25:
                if nm == 'sales': rc = min(dv, yv)
                else: pc = min(dv, yv)
                flags.append(['w', f'Check {nm} growth: our two sources differ ({dv*100:,.0f}% and {yv*100:,.0f}% a year). The lower one is used.'])
        if rc is None and len(yr) == 4 and yr[0] and yr[3] and yr[3] > 0 and yr[0] > 0: rc = (yr[0] / yr[3]) ** (1 / 3) - 1; fill.append('sales')
        if pc is None and len(yni) == 4 and yni[0] and yni[3] and yni[3] > 0 and yni[0] > 0: pc = (yni[0] / yni[3]) ** (1 / 3) - 1; fill.append('profit')
        if fill: flags.append(['i', f"3-year {' and '.join(fill)} growth comes from Yahoo, as DalalOS had no figure."])
    if pc is not None and pc > 5: pc = None    # impossible figure with nothing to check it against
    if pc is not None and pc > .5: flags.append(['i', f'Profit grew {pc*100:.0f}% a year for three years. Growth this fast rarely lasts.'])
    jump = rc is not None and rc > .30
    lim = lambda sc: None if sc is None else min(sc, 70) if jump else sc
    G = blend([(35, put('rc3', rc, lim(scale(rc, 0, .20)))), (40, put('pc3', pc, lim(scale(pc, 0, .25)))), (25, put('pttm', pt, scale(pt, -.10, .25)))])
    if jump: flags.append(['i', f'Sales grew {rc*100:.0f}% a year. Check whether a merger or acquisition explains it. Growth points are capped.'])
    ca = r.get('cautions') or {}
    if 'ttm_revision_status' in ca: flags.append(['i', 'The company revised some past results, so recent growth may be slightly off.'])
    if set(ca) - {'ttm_revision_status'}: flags.append(['i', 'Growth is measured from an unusually small base or a past loss, so read it with care.'])
    e0, e1 = (y.get('eq') or [None])[0], (y.get('eq') + [None, None])[1] if y.get('eq') else None
    if e0 and e1 and yn and e0 - e1 <= yn: e1 = None      # ordinary retained profit explains the rise
    eqj = max([v / b for v, b in ((r.get('equity_latest'), e0), (e0, e1)) if v and b and b > 0 and not usd], default=0)
    if eqj > 1.6: flags.append(['i', 'Net worth jumped, probably from new shares or a merger. Past averages may flatter it.'])
    q = r.get('quarterly_net_income_growth_yoy')
    if q is not None and q < -.15: flags.append(['w', f'Latest quarter profit fell {abs(q)*100:.0f}% from a year ago'])

    # ---- 3. Price paid ----
    eps, pat = r.get('eps_ttm'), r.get('profit_after_tax_ttm')
    pe = r.get('pe') or (price / eps if eps and eps > 0 and price else None)
    pex = r.get('pe_ex_exceptional')
    pe2, pe3 = price / eps if eps and eps > 0 and price else None, ratio(r.get('mcap'), pat)
    if pe and pe2 and abs(pe / pe2 - 1) > .15 and pe3 and abs(pe2 - pe3) < abs(pe - pe3):
        flags.append(['i', f'P/E worked out from the last 12 months ({pe2:.0f}), as the reported one ({pe:.0f}) looked out of date.'])
        pe, pex = pe2, None if pex and abs(pex / pe - 1) < .03 else pex
    if pe and pex and pe3 and pex / pe > 1.25 and abs(pex / pe3 - 1) < .05: flags.append(['w', f'New shares were probably issued: P/E is {pex:.0f} on today’s share count, not {pe:.0f}'])
    elif pe and pex and pex / pe > 1.25: flags.append(['w', f'Profit includes one-off gains: P/E is {pex:.0f} without them, not {pe:.0f}'])
    use = max([x for x in (pe, pex) if x], default=None)
    old = drop < -.35                          # its own past P/E belongs to a different company after a demerger
    own, peer = None if old else ratio(use, r.get('historical_pe_median_5y')), ratio(use, r.get('industry_pe_ex_self'))
    peg = use / (min(pc, .25) * 100) if use and pc and pc > 0 else None
    if lender:
        own = ratio(r.get('pb'), r.get('historical_pb_median_5y'))
        V = blend([(40, put('pbown', own, scale(own, 1.3, .7))), (35, put('pepeer', peer, scale(peer, 1.8, .6))), (25, put('peg', peg, scale(peg, 3, .8)))])
    else:
        V = blend([(40, put('peown', own, scale(own, 1.3, .7))), (30, put('pepeer', peer, scale(peer, 1.8, .6))), (30, put('peg', peg, scale(peg, 3, .8)))])
    if own is None: flags.append(['i', 'No usable 5-year valuation history, so its price is judged only against its industry and growth.'])
    if use and use > 80 and V is not None: V = min(V, 25.0)
    if use and use > 60: flags.append(['w', f'Expensive: you pay ₹{use:.0f} for every ₹1 of yearly profit'])

    # ---- 4. Trend ----
    px, s50, s200, s200b = p.get('px'), p.get('sma50'), p.get('sma200'), p.get('sma200_1m')
    yes = lambda a, b: None if a is None or b is None else 100.0 if a > b else 0.0
    gap = px / s200 - 1 if px and s200 else None
    r6 = p['r6m'] - N['r6m'] if p.get('r6m') is not None and N.get('r6m') is not None else None
    r1 = p['r1y'] - N['r1y'] if p.get('r1y') is not None and N.get('r1y') is not None else None
    T = blend([(30, put('gap200', gap, yes(px, s200))), (15, put('x50', s50 / s200 - 1 if s50 and s200 else None, yes(s50, s200))),
               (15, put('up200', s200 / s200b - 1 if s200 and s200b else None, yes(s200, s200b))), (25, put('rs6', r6, scale(r6, -.15, .15))), (15, put('rs1', r1, scale(r1, -.20, .20)))])
    if split: T = None; ns.append('A demerger or similar event broke its price history')
    rsi = r.get('rsi_14')
    if (gap is not None and gap > .40) or (rsi or 0) > 75: flags.append(['w', 'Has run up a lot recently. Consider waiting or buying in parts.'])
    if p.get('dd5y') is not None and p['dd5y'] < -.60: flags.append(['i', f"Once fell {abs(p['dd5y'])*100:.0f}% from its peak in the last 5 years"])

    # ---- 5. Big money ----
    br = (f['buyers'] - f['sellers']) / (f['buyers'] + f['sellers']) if f and f['buyers'] + f['sellers'] >= 4 else None
    fi, di = r.get('fii_holding_change_qoq'), r.get('dii_holding_change_qoq')
    inst = None if fi is None and di is None else (fi or 0) + (di or 0)
    t = trades.get(isin) or {'buy': 0, 'sell': 0}; tb, ts = t['buy'], t['sell']
    pscore = 50.0 if max(tb, ts) < 1e7 else 100.0 if tb > 2 * ts else 10.0 if ts > 2 * tb else 50.0
    u = untyped.get(isin) or {'buy': 0, 'sell': 0}
    unk = max(u.values()) >= 1e7 and max(tb, ts) < 1e7       # trades were reported, but not whether they were market trades
    if unk: pscore = None
    B = blend([(40, put('funds', br, scale(br, -.5, .5))), (30, put('inst', inst, scale(inst, -2, 2))), (30, put('promo', None if unk else (tb - ts) / 1e7, pscore))])
    if ts > 2 * tb and ts >= 25e7: flags.append(['w', f'Promoters sold ₹{ts/1e7:,.0f} Cr of shares in the market in 90 days'])
    elif u['sell'] > 2 * u['buy'] and u['sell'] >= 25e7: flags.append(['w', f"Promoters reported selling ₹{u['sell']/1e7:,.0f} Cr in 90 days. The data does not say if it was a real sale or a family transfer. Check NSE filings."])
    ph = r.get('promoter_holding_change_qoq')
    if ph is not None and ph <= -2: flags.append(['w', f'Promoter holding fell {abs(ph):.1f} percentage points last quarter'])

    # ---- safety gates ----
    pl = r.get('pledged_pct')
    if pl is not None and pl >= 25: out_.append(f'{pl:.0f}% of promoter shares are pledged or under some restriction')
    elif pl is not None and pl >= 5: flags.append(['w', f'{pl:.0f}% of promoter shares are pledged or under some restriction'])
    if pl is None: flags.append(['i', 'Pledge figure not available. Check NSE filings.'])
    if pat is not None and pat <= 0: out_.append('Made a loss over the last 12 months')
    if r.get('equity_latest') is not None and r['equity_latest'] <= 0: out_.append('Owes more than it owns (negative net worth)')
    tv = r.get('avg_traded_value_20d')
    if tv is not None and tv < 2e7: out_.append('Too few shares trade each day (under ₹2 Cr)')
    if not lender and not usd and yn and dn and dn > 0 and abs(yn - dn) / dn > .30: flags.append(['w', f'Check profit: our two sources differ for last year (₹{dn/1e7:,.0f} Cr and ₹{yn/1e7:,.0f} Cr). One may count only the owners’ share.'])
    if g in CYCLICAL: flags.append(['i', 'Cyclical: profits swing with prices and demand. A low P/E can mean profits are near a peak.'])
    if typ == 'insurer': ns.append('Insurers need different measures, such as embedded value, that this data does not have')
    elif typ == 'reit': ns.append('This is a REIT (it owns rented property), judged on rent yield, not on these measures')
    elif s in HOLDCO: ns.append('A holding company: its value comes from the shares it owns, which these measures cannot judge')
    elif not p.get('n'): ns.append('Its price history did not load in this update')
    elif (p.get('n') or 0) < 250: ns.append('Listed for less than a year, so there is too little history')
    elif Q is None or G is None or V is None or T is None: ns.append('Too much data is missing: ' + ', '.join(k for k, v in (('quality', Q), ('growth', G), ('price', V), ('trend', T)) if v is None))
    st = 'out' if out_ else 'ns' if ns else 'ok'
    rd = lambda v, k=4: None if v is None else round(v, k)
    return {'s': s, 'i': isin, 'n': r['n'], 'g': g, 'ind': industry, 'cap': cap, 't': typ, 'mc': rd((r.get('mcap') or 0) / 1e7, 0), 'p': price, 'st': st, 'why': out_ or ns,
            'sc': [Q, G, V, T, B], 'm': M, 'fl': flags,
            'x': {'pe': rd(use, 1), 'pb': rd(r.get('pb'), 2), 'roe': rd(r.get('roe')), 'dy': rd(r.get('dividend_yield')), 'pl': pl, 'ph': r.get('promoter_pct'), 'r1y': rd(p.get('r1y')), 'r3y': rd(p.get('r3y')),
                  'dd': rd(p.get('dd5y'), 3), 'n': p.get('n'), 'vol': rd(p.get('vol'), 3), 'hi': rd(px / p['hi52'] - 1 if px and p.get('hi52') else None, 3), 'rsi': rd(rsi, 0), 'tb': rd(tb / 1e7, 1), 'ts': rd(ts / 1e7, 1),
                  'fb': f and f['buyers'], 'fs': f and f['sellers'], 'fh': f and f['holders'], 'q': rd(q, 3), 'nq': (npa.get(isin) or {}).get('q'), 'beta': rd(r.get('beta_1y'), 2)}, 'w': p.get('w')}

def total(sc, w=(30, 20, 20, 20, 10)):
    have = [(a, b) for a, b in zip(w, sc) if b is not None]
    return sum(a * b for a, b in have) / sum(a for a, _ in have)

if __name__ == '__main__':
    import sys
    raw, npa = json.load(open(sys.argv[1])), json.load(open(sys.argv[2]))
    idx = lambda n: json.load(open('data/' + json.load(open(f'data/{n}_index.json'))['latest']))
    json.dump(build(raw, npa, idx('flows'), idx('holdings')), open(sys.argv[3], 'w'), separators=(',', ':'))
