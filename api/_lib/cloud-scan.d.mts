export function runCloudScan(env: Record<string, string | undefined>): Promise<
  | { ok: false; missing: string[] }
  | { ok: boolean; marketOpen: boolean; decision?: string; status?: string; created?: string | null; events: number; tests: number; error?: string }
>;
