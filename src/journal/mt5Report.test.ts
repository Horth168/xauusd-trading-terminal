import { describe, expect, it } from 'vitest';
import { classifyCash, contractSizeFor, decodeReport, normaliseSymbol, num, parseReport, reportNet, wall } from './mt5Report';
import { draftToTrade, makeDrafts } from './screenshotParse';

/* Synthetic reports shaped like real MetaTrader exports (no real account data). */
const MT5 = `<html><body><table>
<tr><td colspan="13"><b>Trade History Report</b></td></tr>
<tr><td>Name:</td><td colspan="5"><b>TEST TRADER</b></td></tr>
<tr><td>Account:</td><td colspan="5"><b>123456 (USD, Exness-MT5Real8, real, Hedge)</b></td></tr>
<tr><td>Company:</td><td colspan="5"><b>Exness Technologies Ltd</b></td></tr>
<tr><th colspan="14"><div><b>Positions</b></div></th></tr>
<tr><td>Time</td><td>Position</td><td>Symbol</td><td>Type</td><td class="hidden" colspan="8"></td><td>Volume</td><td>Price</td><td>S / L</td><td>T / P</td><td>Time</td><td>Price</td><td>Commission</td><td>Swap</td><td colspan="2">Profit</td></tr>
<tr><td>2026.11.05 14:44:38</td><td>1001</td><td>XAUUSDm</td><td>buy</td><td class="hidden" colspan="8"></td><td>0.02</td><td>4098.615</td><td>4083.298</td><td>4149.050</td><td>2026.11.05 15:06:40</td><td>4108.212</td><td>0.00</td><td>0.00</td><td colspan="2">19.19</td></tr>
<tr><td>2026.11.06 09:00:00</td><td>1002</td><td>XAUUSDm</td><td>sell</td><td class="hidden" colspan="8"></td><td>0.10</td><td>4100.00</td><td></td><td></td><td>2026.11.06 10:30:00</td><td>4110.00</td><td>-0.70</td><td>-1.20</td><td colspan="2">-100.00</td></tr>
<tr><td>2026.11.07 12:00:00</td><td>1003</td><td>BTCUSDm</td><td>buy</td><td class="hidden" colspan="8"></td><td>0.01</td><td>90 000.00</td><td></td><td></td><td>2026.11.07 13:00:00</td><td>91 000.00</td><td>0.00</td><td>0.00</td><td colspan="2">10.00</td></tr>
<tr><th colspan="14"><div><b>Orders</b></div></th></tr>
<tr><td>Open Time</td><td>Order</td><td>Symbol</td><td>Type</td><td>Volume</td><td>Price</td><td>S / L</td><td>T / P</td><td>Time</td><td>State</td><td>Comment</td></tr>
<tr><td>2026.11.05 14:44:38</td><td>9001</td><td>XAUUSDm</td><td>buy</td><td>0.02 / 0.02</td><td>market</td><td></td><td></td><td>2026.11.05 14:44:38</td><td>filled</td><td></td></tr>
<tr><th colspan="14"><div><b>Deals</b></div></th></tr>
<tr><td>Time</td><td>Deal</td><td>Symbol</td><td>Type</td><td>Direction</td><td>Volume</td><td>Price</td><td>Order</td><td>Cost</td><td>Commission</td><td>Fee</td><td>Swap</td><td>Profit</td><td>Balance</td><td>Comment</td></tr>
<tr><td>2026.11.03 06:55:46</td><td>5001</td><td></td><td>balance</td><td></td><td></td><td></td><td></td><td></td><td>0.00</td><td>0.00</td><td>0.00</td><td>40.00</td><td>170.00</td><td>D-ALLINT-USD-INT-1</td></tr>
<tr><td>2026.11.05 00:35:06</td><td>5002</td><td></td><td>balance</td><td></td><td></td><td></td><td></td><td></td><td>0.00</td><td>0.00</td><td>0.00</td><td>-1 100.00</td><td>70.00</td><td>W-ALLINT-USD-INT-2</td></tr>
<tr><td>2026.11.06 06:25:51</td><td>5003</td><td></td><td>balance</td><td></td><td></td><td></td><td></td><td></td><td>0.00</td><td>0.00</td><td>0.00</td><td>1.08</td><td>71.08</td><td>EXD-CASHBACK-3</td></tr>
<tr><td>2026.11.05 14:44:38</td><td>6001</td><td>XAUUSDm</td><td>buy</td><td>in</td><td>0.02</td><td>4098.615</td><td>9001</td><td></td><td>0.00</td><td>0.00</td><td>0.00</td><td>0.00</td><td>70.00</td><td></td></tr>
<tr><td>2026.11.05 15:06:40</td><td>6002</td><td>XAUUSDm</td><td>sell</td><td>out</td><td>0.02</td><td>4108.212</td><td>9002</td><td></td><td>0.00</td><td>0.00</td><td>0.00</td><td>19.19</td><td>89.19</td><td>[tp 4108.212]</td></tr>
<tr><td>2026.11.06 10:30:00</td><td>6003</td><td>XAUUSDm</td><td>buy</td><td>out</td><td>0.10</td><td>4110.00</td><td>9003</td><td></td><td>-0.70</td><td>0.00</td><td>-1.20</td><td>-100.00</td><td>-12.71</td><td>[sl 4110.00]</td></tr>
<tr><td>2026.11.07 13:00:00</td><td>6004</td><td>BTCUSDm</td><td>sell</td><td>out</td><td>0.01</td><td>91 000.00</td><td>9004</td><td></td><td>0.00</td><td>0.00</td><td>0.00</td><td>10.00</td><td>-2.71</td><td></td></tr>
<tr><th colspan="14"><div><b>Open Positions</b></div></th></tr>
<tr><td>Time</td><td>Position</td><td>Symbol</td><td>Type</td><td>Volume</td><td>Price</td><td>S / L</td><td>T / P</td><td>Market Price</td><td>Swap</td><td>Profit</td><td>Comment</td></tr>
<tr><td>2026.11.27 13:16:11</td><td>1004</td><td>XAUUSDm</td><td>buy</td><td>0.02</td><td>3658.049</td><td></td><td></td><td>3660.000</td><td>0.00</td><td>3.90</td><td></td></tr>
<tr><th colspan="14"><div><b>Results</b></div></th></tr>
<tr><td>Total Net Profit:</td><td>-72.71</td><td>Gross Profit:</td><td>29.19</td><td>Gross Loss:</td><td>-100.00</td></tr>
</table></body></html>`;

const MT4 = `<html><body><table>
<tr><td colspan=2><b>Account: 777</b></td><td colspan=5><b>Name: Test</b></td></tr>
<tr><td colspan=13><b>Closed Transactions:</b></td></tr>
<tr><td>Ticket</td><td>Open Time</td><td>Type</td><td>Size</td><td>Item</td><td>Price</td><td>S / L</td><td>T / P</td><td>Close Time</td><td>Price</td><td>Commission</td><td>Taxes</td><td>Swap</td><td>Profit</td></tr>
<tr><td>11</td><td>2026.11.01 08:00:00</td><td>balance</td><td colspan=10>Deposit via bank</td><td>500.00</td></tr>
<tr><td>12</td><td>2026.11.02 10:00</td><td>buy</td><td>0.50</td><td>xauusd.gtc</td><td>4000.00</td><td>3990.00</td><td>4020.00</td><td>2026.11.02 11:00</td><td>4010.00</td><td>-3.50</td><td>0.00</td><td>0.00</td><td>500.00</td></tr>
<tr><td>13</td><td>2026.11.03 10:00</td><td>sell limit</td><td>0.50</td><td>xauusd.gtc</td><td>4050.00</td><td>0.00</td><td>0.00</td><td>2026.11.03 12:00</td><td>4050.00</td><td>&nbsp;</td><td>&nbsp;</td><td>&nbsp;</td><td>cancelled</td></tr>
<tr><td colspan=13><b>Open Trades:</b></td></tr>
<tr><td>14</td><td>2026.11.28 10:00</td><td>sell</td><td>0.10</td><td>xauusd.gtc</td><td>4000.00</td><td>0.00</td><td>0.00</td><td>&nbsp;</td><td>4001.00</td><td>0.00</td><td>0.00</td><td>0.00</td><td>-10.00</td></tr>
<tr><td colspan=13><b>Summary:</b></td></tr>
<tr><td>Total Net Profit:</td><td>496.50</td></tr>
</table></body></html>`;

const utf16 = (s: string) => {
  const b = new Uint8Array(2 + s.length * 2);
  b[0] = 0xff; b[1] = 0xfe;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); b[2 + i * 2] = c & 0xff; b[3 + i * 2] = c >> 8; }
  return b.buffer;
};

describe('MT5 trade history report', () => {
  const r = parseReport(decodeReport(utf16(MT5)));

  it('decodes UTF-16 exports and reads only closed positions (hidden columns skipped)', () => {
    expect(r.summary.format).toBe('mt5');
    expect(r.trades).toHaveLength(3);
    expect(r.trades[0]).toMatchObject({ ticket: '1001', symbol: 'XAUUSDm', side: 'buy', lots: 0.02, openPrice: 4098.615, closePrice: 4108.212, sl: 4083.298, tp: 4149.05, openTime: '2026-11-05 14:44:38', closeTime: '2026-11-05 15:06:40', profit: 19.19 });
    expect(r.trades[1]).toMatchObject({ side: 'sell', sl: null, tp: null, commission: -0.7, swap: -1.2, profit: -100 });
    expect(r.trades[2].openPrice).toBe(90000); // "90 000.00"
    expect(r.openPositions).toBe(1);
  });

  it('net of imported trades equals the platform total', () => {
    expect(reportNet(r.trades)).toBe(-72.71);
    expect(r.summary.totalNetProfit).toBe(-72.71);
  });

  it('classifies balance rows: deposit, withdrawal, cashback — never trades', () => {
    expect(r.cashflows.map((c) => [c.kind, c.amount])).toEqual([['deposit', 40], ['withdrawal', 1100], ['cashback', 1.08]]);
    expect(r.cashflows[0]).toMatchObject({ dealId: '5001', wallTime: '2026-11-03 06:55:46' });
  });

  it('reads account/broker header', () => {
    expect(r.summary.broker).toBe('Exness Technologies Ltd');
    expect(r.summary.currency).toBe('USD');
  });

  it('maps to journal trades with the broker profit and the right contract size per symbol', () => {
    const rows = r.trades.map((t) => ({ ...t, symbol: normaliseSymbol(t.symbol) }));
    const ds = makeDrafts(rows, { brokerTz: 'UTC', contractSize: 100, existing: [] }).map((d) => ({ ...d, contractSize: contractSizeFor(d.symbol, 100), source: 'mt5' as const, useBrokerProfit: true }));
    const gold = draftToTrade(ds[1], 100);
    expect(gold).toMatchObject({ instrument: 'XAUUSD', side: 'sell', contractSize: 100, pnl: -100, commission: 0.7, swap: 1.2, fees: 1.9, source: 'mt5', mt5PositionId: 1002 });
    expect(gold.date).toBe(Date.UTC(2026, 10, 6, 10, 30) / 1000);
    expect(draftToTrade(ds[2], 100)).toMatchObject({ instrument: 'BTCUSD', contractSize: 1, pnl: 10 });
    // re-importing the same report finds every position by its MT5 ticket
    const again = makeDrafts(r.trades, { brokerTz: 'UTC', contractSize: 100, existing: [{ id: 'x', date: 0, entry: 0, lots: 0, side: 'buy', mt5PositionId: 1001 } as any] });
    expect(again[0].duplicateOf).toBe('x');
  });
});

describe('MT4 statement (e.g. GTC)', () => {
  const r = parseReport(MT4);
  it('reads closed trades, skips cancelled orders and open trades, keeps balance rows as cash', () => {
    expect(r.summary.format).toBe('mt4');
    expect(r.trades).toHaveLength(1);
    expect(r.trades[0]).toMatchObject({ ticket: '12', side: 'buy', lots: 0.5, symbol: 'xauusd.gtc', openPrice: 4000, closePrice: 4010, sl: 3990, tp: 4020, closeTime: '2026-11-02 11:00:00', commission: -3.5, profit: 500 });
    expect(r.openPositions).toBe(1);
    expect(r.cashflows).toEqual([expect.objectContaining({ kind: 'deposit', amount: 500, wallTime: '2026-11-01 08:00:00' })]);
    expect(reportNet(r.trades)).toBe(496.5);
    expect(r.summary.totalNetProfit).toBe(496.5);
  });
});

describe('helpers', () => {
  it('parses broker numbers and times', () => {
    expect(num('1 674.41')).toBe(1674.41);
    expect(num('-1,244.64')).toBe(-1244.64);
    expect(num('')).toBeNull();
    expect(wall('2026.11.05 14:44')).toBe('2026-11-05 14:44:00');
    expect(wall('not a date')).toBeNull();
  });
  it('normalises broker symbols and contract sizes', () => {
    expect(normaliseSymbol('XAUUSDm')).toBe('XAUUSD');
    expect(normaliseSymbol('XAUUSD.r')).toBe('XAUUSD');
    expect(normaliseSymbol('xauusd.gtc')).toBe('XAUUSD');
    expect(normaliseSymbol('GOLD#')).toBe('XAUUSD');
    expect(contractSizeFor('XAUUSDm', 100)).toBe(100);
    expect(contractSizeFor('BTCUSDm', 100)).toBe(1);
    expect(contractSizeFor('EURUSD', 100)).toBe(100000);
  });
  it('classifies cash by sign and comment', () => {
    expect(classifyCash(50, 'D-KHBANKGT-USD-1')).toBe('deposit');
    expect(classifyCash(-20, 'W-ALLINT-USD-1')).toBe('withdrawal');
    expect(classifyCash(0.52, 'EXD-CASHBACK-4')).toBe('cashback');
  });
});

describe('exit reasons (TP / SL)', () => {
  const r = parseReport(MT5);
  it('reads [tp] / [sl] tags from the closing deals; untagged closes are manual', () => {
    expect(r.trades.map((t) => t.exitReason)).toEqual(['tp', 'sl', 'manual']);
  });
  it('carries the reason through drafts into the journal trade', () => {
    const ds = makeDrafts(r.trades, { brokerTz: 'UTC', contractSize: 100, existing: [] });
    expect(draftToTrade(ds[0], 100).exitReason).toBe('tp');
  });
});
