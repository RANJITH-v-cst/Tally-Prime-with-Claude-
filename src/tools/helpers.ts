import { z } from "zod";
import { config } from "../config.js";
import { TallyError } from "../tally/client.js";

export type ToolResult = {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
  [key: string]: unknown;
};

const MAX_CHARS = 120_000;

export function ok(data: unknown, note?: string): ToolResult {
  let body = typeof data === "string" ? data : JSON.stringify(data, null, 1);
  if (body.length > MAX_CHARS) {
    body = body.slice(0, MAX_CHARS) + `\n... [output cut at ${MAX_CHARS} characters. Narrow the date range, add filters, or lower "limit"/use "offset".]`;
  }
  return { content: [{ type: "text", text: note ? `${note}\n${body}` : body }] };
}

export function fail(err: unknown): ToolResult {
  const msg = err instanceof Error ? err.message : String(err);
  const hint =
    err instanceof TallyError && err.kind === "connection"
      ? ""
      : err instanceof TallyError && err.kind === "tally"
        ? "\nHint: check the company name (tally_list_companies), the date range, and that the object/field names exist in this TallyPrime release."
        : "";
  return { content: [{ type: "text", text: `Error: ${msg}${hint}` }], isError: true };
}

export async function guard(fn: () => Promise<ToolResult>): Promise<ToolResult> {
  try {
    return await fn();
  } catch (e) {
    return fail(e);
  }
}

export function page<T>(rows: T[], limit: number, offset: number) {
  const cap = Math.min(limit, config.maxRows);
  const slice = rows.slice(offset, offset + cap);
  return { total: rows.length, offset, returned: slice.length, hasMore: offset + slice.length < rows.length, rows: slice };
}

/* shared zod fragments */
export const company = z.string().optional().describe("Exact company name as shown in Tally. Omit to use TALLY_COMPANY or the company active in Tally.");
export const isoDate = (what: string) => z.string().describe(`${what} (YYYY-MM-DD)`);
export const limitArg = z.number().int().min(1).max(5000).default(200).describe("Max rows to return");
export const offsetArg = z.number().int().min(0).default(0).describe("Rows to skip (pagination)");

export const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
export const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;
export const DESTRUCTIVE = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false } as const;

export function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function parseQty(s: string): number {
  const n = Number.parseFloat(String(s).replace(/,/g, ""));
  return Number.isFinite(n) ? n : 0;
}

export function parseRate(s: string): number {
  const n = Number.parseFloat(String(s).split("/")[0].replace(/,/g, ""));
  return Number.isFinite(n) ? n : 0;
}
