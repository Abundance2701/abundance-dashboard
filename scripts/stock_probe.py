"""TEST ONLY: fetch three companies' financials from Yahoo Finance and save them on this test branch."""
import json
import yfinance as yf
out = {}
for sym in ['NTPC.NS', 'HDFCBANK.NS', 'TITAN.NS']:
    try:
        k = yf.Ticker(sym)
        r = {'info': {a: b for a, b in k.info.items() if not isinstance(b, (list, dict)) and len(str(b)) < 120}}
        for a in ('income_stmt', 'balance_sheet', 'cashflow', 'quarterly_income_stmt'):
            df = getattr(k, a)
            r[a] = {'cols': [str(c)[:10] for c in df.columns], 'rows': {i: [None if v != v else float(v) for v in df.loc[i]] for i in df.index}}
        out[sym] = r
    except Exception as e:
        out[sym] = {'error': repr(e)[:300]}
json.dump(out, open('data/_probe.json', 'w'), indent=0, default=str)
