import { saveDoc } from '../lib/db';
import { parseTradeCsv } from './csv';
import type { JournalTrade } from './stats';

export { exportCsv, exportCsvRows, parseTradeCsv, EXPORT_COLUMNS } from './csv';

export async function importCsv(text: string, defaultContractSize = 100): Promise<number> {
  const { trades } = parseTradeCsv(text, defaultContractSize);
  for (const t of trades) await saveDoc<JournalTrade>('trades', t as JournalTrade);
  return trades.length;
}

export async function importCsvDetailed(text: string, defaultContractSize = 100): Promise<{ imported: number; skipped: number }> {
  const { trades, skipped } = parseTradeCsv(text, defaultContractSize);
  for (const t of trades) await saveDoc<JournalTrade>('trades', t as JournalTrade);
  return { imported: trades.length, skipped };
}
