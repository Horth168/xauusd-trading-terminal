/** Pure label helpers (no browser/Firebase imports) so the scanner and tests can use them too. */
export function providerLabel(kind: string | null | undefined): string {
  if (kind === 'pyth') return 'Pyth Network';
  if (kind === 'twelvedata') return 'Twelve Data';
  if (kind === 'goldapi') return 'gold-api.com';
  if (kind === 'mt5') return 'Exness MT5 (legacy record)';
  return 'No data source';
}
