function num(name: string, fallback: number): number {
  const v = process.env[name];
  if (v === undefined || v.trim() === "") return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function flag(name: string): boolean {
  const v = (process.env[name] ?? "").trim().toLowerCase();
  return v === "1" || v === "true" || v === "yes" || v === "on";
}

export const config = {
  host: process.env.TALLY_HOST?.trim() || "127.0.0.1",
  port: num("TALLY_PORT", 9000),
  defaultCompany: process.env.TALLY_COMPANY?.trim() || "",
  timeoutMs: num("TALLY_TIMEOUT_MS", 90000),
  retries: num("TALLY_RETRIES", 2),
  allowWrite: flag("TALLY_ALLOW_WRITE"),
  allowDelete: flag("TALLY_ALLOW_DELETE"),
  maxRows: num("TALLY_MAX_ROWS", 2000),
  cacheTtlMs: num("TALLY_CACHE_TTL_SECONDS", 30) * 1000,
  http: {
    host: process.env.MCP_HTTP_HOST?.trim() || "127.0.0.1",
    port: num("MCP_HTTP_PORT", 3333),
    token: process.env.MCP_AUTH_TOKEN?.trim() || "",
  },
};
