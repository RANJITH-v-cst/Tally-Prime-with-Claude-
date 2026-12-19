import http from "node:http";
import { config } from "../config.js";
import { sanitizeXml } from "./xml.js";

export class TallyError extends Error {
  constructor(message: string, public readonly kind: "connection" | "timeout" | "tally" | "parse" = "tally") {
    super(message);
    this.name = "TallyError";
  }
}

/** Decode a response body: Tally can answer in UTF-8 or UTF-16LE depending on the request/version. */
function decode(buf: Buffer): string {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString("utf16le");
  if (buf.length >= 4 && buf[1] === 0x00 && buf[3] === 0x00) return buf.toString("utf16le");
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return buf.subarray(3).toString("utf8");
  return buf.toString("utf8");
}

function rawPost(xml: string, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const body = Buffer.from(xml, "utf8");
    const req = http.request(
      {
        host: config.host,
        port: config.port,
        method: "POST",
        path: "/",
        headers: { "Content-Type": "text/xml; charset=utf-8", "Content-Length": body.length, Connection: "close" },
        timeout: timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => resolve(decode(Buffer.concat(chunks))));
        res.on("error", reject);
      }
    );
    req.on("timeout", () => {
      req.destroy(new TallyError(`Tally did not answer within ${Math.round(timeoutMs / 1000)}s. It may be busy, showing a dialog, or the date range is too large.`, "timeout"));
    });
    req.on("error", (err) => {
      if (err instanceof TallyError) return reject(err);
      const code = (err as NodeJS.ErrnoException).code;
      reject(
        new TallyError(
          code === "ECONNREFUSED"
            ? `Cannot reach TallyPrime at ${config.host}:${config.port} (ECONNREFUSED). Open TallyPrime and enable F1 > Settings > Connectivity > Client/Server > "TallyPrime acts as" Server / Both, port ${config.port}.`
            : `Connection to TallyPrime failed: ${err.message}`,
          "connection"
        )
      );
    });
    req.write(body);
    req.end();
  });
}

/**
 * Tally's gateway is single threaded: concurrent requests make it stall or drop. Every request goes through
 * this one-at-a-time queue.
 */
let tail: Promise<unknown> = Promise.resolve();
function enqueue<T>(job: () => Promise<T>): Promise<T> {
  const run = tail.then(job, job);
  tail = run.catch(() => undefined);
  return run;
}

/** Tally answers HTTP 200 even for failures; the error text is inside the XML. */
export function detectTallyError(xml: string): string | null {
  const lineErr = /<LINEERROR>([\s\S]*?)<\/LINEERROR>/i.exec(xml);
  if (lineErr) {
    const t = lineErr[1].trim();
    if (/SVCurrentCompany/i.test(t)) return `Tally could not select the requested company (${t}). Check the exact name with tally_list_companies and that the company is open (loaded) in TallyPrime.`;
    return t;
  }
  const trimmed = xml.trim();
  if (/^<ENVELOPE>\s*<\/ENVELOPE>$/i.test(trimmed)) return null;
  if (/Unknown Request, cannot be processed/i.test(xml)) return "Tally: Unknown Request, cannot be processed (report/collection name not recognised).";
  if (/Could not set 'SVCurrentCompany'/i.test(xml)) return "Tally could not select the requested company. Check the exact name and that it is open (loaded) in TallyPrime.";
  const importResult = /<IMPORTRESULT>/i.test(xml) || /<RESPONSE>/i.test(xml);
  if (importResult) {
    const status = /<STATUS>(\d+)<\/STATUS>/i.exec(xml);
    if (status && status[1] === "0") return "Tally reported STATUS 0 (import failed).";
  }
  return null;
}

export interface PostOptions {
  timeoutMs?: number;
  retries?: number;
  /** If true, a Tally-level error is returned instead of thrown (used by imports to show full result). */
  allowTallyError?: boolean;
}

export async function postXml(xml: string, opts: PostOptions = {}): Promise<string> {
  const retries = opts.retries ?? config.retries;
  const timeoutMs = opts.timeoutMs ?? config.timeoutMs;
  return enqueue(async () => {
    let lastErr: unknown;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        const raw = await rawPost(xml, timeoutMs);
        const clean = sanitizeXml(raw);
        const err = detectTallyError(clean);
        if (err && !opts.allowTallyError) throw new TallyError(err, "tally");
        return clean;
      } catch (e) {
        lastErr = e;
        // Only transport problems are worth retrying (Tally may have dropped an idle connection / be reloading a company).
        const retryable = e instanceof TallyError && (e.kind === "connection" || e.kind === "timeout");
        if (!retryable || attempt === retries) break;
        await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
      }
    }
    throw lastErr;
  });
}

/* ---------- tiny TTL cache for master data ---------- */

const cache = new Map<string, { at: number; value: unknown }>();

export async function cached<T>(key: string, fn: () => Promise<T>): Promise<T> {
  if (config.cacheTtlMs <= 0) return fn();
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < config.cacheTtlMs) return hit.value as T;
  const value = await fn();
  cache.set(key, { at: Date.now(), value });
  return value;
}

export function clearCache(): void {
  cache.clear();
}
