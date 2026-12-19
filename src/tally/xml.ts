import { XMLParser } from "fast-xml-parser";

/* ---------- escaping & sanitising ---------- */

export function esc(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/**
 * Tally sometimes emits characters that are illegal in XML 1.0 (e.g. &#4; for the
 * Rs. symbol / formatting bytes). Strip them before parsing or the parser throws.
 */
export function sanitizeXml(xml: string): string {
  return xml
    .replace(/&#(?:[0-8]|1[1-2]|1[4-9]|2[0-9]|3[0-1]);/g, "")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "");
}

/** Identifiers (collection names, method names, TDL object types) must be plain words. */
export function assertIdentifier(value: string, what: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_ .]*$/.test(value)) {
    throw new Error(`Invalid ${what}: "${value}". Only letters, digits, space, underscore and dot are allowed.`);
  }
  return value;
}

/* ---------- dates ---------- */

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Accepts YYYY-MM-DD, YYYYMMDD or D-Mon-YYYY. Returns YYYYMMDD (Tally's native request format). */
export function toTallyDate(input: string): string {
  const s = input.trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (m) return `${m[1]}${m[2]}${m[3]}`;
  m = /^(\d{4})(\d{2})(\d{2})$/.exec(s);
  if (m) return s;
  m = /^(\d{1,2})-([A-Za-z]{3})[A-Za-z]*-(\d{2,4})$/.exec(s);
  if (m) {
    const mi = MONTHS.findIndex((x) => x.toLowerCase() === m![2].toLowerCase());
    if (mi >= 0) {
      const y = m[3].length === 2 ? `20${m[3]}` : m[3];
      return `${y}${String(mi + 1).padStart(2, "0")}${m[1].padStart(2, "0")}`;
    }
  }
  throw new Error(`Unrecognised date "${input}". Use YYYY-MM-DD.`);
}

export function tallyDateToIso(d: string | undefined): string {
  if (!d) return "";
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(d.trim());
  return m ? `${m[1]}-${m[2]}-${m[3]}` : d;
}

export function isoToDate(iso: string): Date {
  return new Date(`${tallyDateToIso(iso)}T00:00:00Z`);
}

export function dateToIso(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** Split [from,to] (YYYYMMDD) into calendar-month chunks. Tally's gateway is single threaded and big ranges time out. */
export function monthChunks(from: string, to: string): Array<{ from: string; to: string }> {
  const start = isoToDate(from);
  const end = isoToDate(to);
  if (start > end) throw new Error("from date is after to date");
  const out: Array<{ from: string; to: string }> = [];
  let cur = start;
  while (cur <= end) {
    const monthEnd = new Date(Date.UTC(cur.getUTCFullYear(), cur.getUTCMonth() + 1, 0));
    const chunkEnd = monthEnd < end ? monthEnd : end;
    out.push({ from: dateToIso(cur).replace(/-/g, ""), to: dateToIso(chunkEnd).replace(/-/g, "") });
    cur = new Date(Date.UTC(chunkEnd.getUTCFullYear(), chunkEnd.getUTCMonth(), chunkEnd.getUTCDate() + 1));
  }
  return out;
}

/** Indian financial year start (1-Apr) for a date. */
export function fyStart(iso: string): string {
  const d = isoToDate(iso);
  const y = d.getUTCMonth() >= 3 ? d.getUTCFullYear() : d.getUTCFullYear() - 1;
  return `${y}0401`;
}

/* ---------- envelopes ---------- */

export interface StaticVars {
  company?: string;
  from?: string;
  to?: string;
  extra?: Record<string, string>;
}

export function staticVarsXml(v: StaticVars): string {
  const parts = ["<SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>"];
  if (v.company) parts.push(`<SVCURRENTCOMPANY>${esc(v.company)}</SVCURRENTCOMPANY>`);
  if (v.from) parts.push(`<SVFROMDATE>${esc(v.from)}</SVFROMDATE>`);
  if (v.to) parts.push(`<SVTODATE>${esc(v.to)}</SVTODATE>`);
  for (const [k, val] of Object.entries(v.extra ?? {})) {
    parts.push(`<${assertIdentifier(k, "static variable").replace(/ /g, "")}>${esc(val)}</${k.replace(/ /g, "")}>`);
  }
  return parts.join("");
}

export interface CollectionSpec {
  name?: string;
  type: string; // TDL object type e.g. Ledger, Voucher, Stock Item
  fetch?: string[];
  nativeMethods?: string[];
  compute?: Record<string, string>; // fieldName -> TDL expression
  filter?: string; // TDL expression (single, may reference ##vars / $methods)
  childOf?: string;
  belongsTo?: boolean;
}

export function collectionRequest(spec: CollectionSpec, vars: StaticVars): string {
  const name = assertIdentifier(spec.name ?? "TallyMcpColl", "collection name").replace(/ /g, "");
  const type = assertIdentifier(spec.type, "object type");
  const lines: string[] = [`<COLLECTION NAME="${name}" ISMODIFY="No" ISFIXED="No" ISINITIALIZE="No" ISOPTION="No" ISINTERNAL="No">`];
  lines.push(`<TYPE>${esc(type)}</TYPE>`);
  if (spec.childOf) lines.push(`<CHILDOF>${esc(spec.childOf)}</CHILDOF>`, `<BELONGSTO>${spec.belongsTo ? "Yes" : "No"}</BELONGSTO>`);
  if (spec.fetch?.length) lines.push(`<FETCH>${esc(spec.fetch.map((f) => assertIdentifier(f, "fetch field")).join(", "))}</FETCH>`);
  if (spec.nativeMethods?.length) lines.push(`<NATIVEMETHOD>${esc(spec.nativeMethods.map((f) => assertIdentifier(f, "native method")).join(", "))}</NATIVEMETHOD>`);
  for (const [field, expr] of Object.entries(spec.compute ?? {})) {
    lines.push(`<COMPUTE>${esc(`${assertIdentifier(field, "compute field name")} : ${expr}`)}</COMPUTE>`);
  }
  if (spec.filter) {
    lines.push(`<FILTER>${name}Filter</FILTER>`);
  }
  lines.push("</COLLECTION>");
  const filterDef = spec.filter
    ? `<SYSTEM TYPE="Formulae" NAME="${name}Filter" ISMODIFY="No" ISFIXED="No" ISINTERNAL="No">${esc(spec.filter)}</SYSTEM>`
    : "";
  return (
    `<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE><ID>${name}</ID></HEADER>` +
    `<BODY><DESC><STATICVARIABLES>${staticVarsXml(vars)}</STATICVARIABLES>` +
    `<TDL><TDLMESSAGE>${lines.join("")}${filterDef}</TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>`
  );
}

export function reportRequest(reportName: string, vars: StaticVars): string {
  return (
    `<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Data</TYPE><ID>${esc(reportName)}</ID></HEADER>` +
    `<BODY><DESC><STATICVARIABLES>${staticVarsXml(vars)}</STATICVARIABLES></DESC></BODY></ENVELOPE>`
  );
}

/* ---------- parsing ---------- */

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  textNodeName: "#text",
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
  processEntities: true,
});

export function parseXml(xml: string): any {
  return parser.parse(sanitizeXml(xml));
}

/** Collapse a parsed node into plain JSON: {"X": {"#text": "1", "@_TYPE": "Amount"}} -> {"X": "1"}. */
export function flatten(node: any): any {
  if (node === null || node === undefined) return "";
  if (Array.isArray(node)) return node.map(flatten);
  if (typeof node !== "object") return node;
  const keys = Object.keys(node).filter((k) => !k.startsWith("@_") || k === "@_NAME" || k === "@_RESERVEDNAME");
  const onlyText = keys.length === 1 && keys[0] === "#text";
  if (onlyText) return node["#text"];
  const out: Record<string, any> = {};
  for (const k of keys) {
    if (k === "#text") continue;
    const key = k === "@_NAME" ? "NAME" : k === "@_RESERVEDNAME" ? "RESERVEDNAME" : k;
    out[key] = flatten(node[k]);
  }
  if (keys.length === 0) return "";
  return out;
}

export function asArray<T>(v: T | T[] | undefined): T[] {
  if (v === undefined || v === null) return [];
  return Array.isArray(v) ? v : [v];
}

/** Text value of a field that may be a string, or an object (e.g. list wrappers). */
export function text(v: any): string {
  if (v === undefined || v === null) return "";
  if (typeof v === "string") return v;
  if (typeof v === "object" && "#text" in v) return String(v["#text"]);
  return "";
}

export function num(v: any): number {
  const n = Number.parseFloat(text(v).replace(/,/g, ""));
  return Number.isFinite(n) ? n : 0;
}

/** Tally amount strings can carry "Dr"/"Cr" suffixes. Returns the signed number (Dr negative, Cr positive). */
export function signedAmount(v: any): number {
  const raw = text(v).replace(/,/g, "").trim();
  if (!raw) return 0;
  const m = /^(-?[\d.]+)\s*(Dr|Cr)?/i.exec(raw);
  if (!m) return 0;
  let n = Number.parseFloat(m[1]);
  if (!Number.isFinite(n)) return 0;
  if (m[2]) n = Math.abs(n) * (m[2].toLowerCase() === "dr" ? -1 : 1);
  return n;
}

/** Pull object rows out of a Collection export: ENVELOPE.COLLECTION.<TYPE>[]. */
export function collectionRows(doc: any): Array<Record<string, any>> {
  const coll = doc?.ENVELOPE?.BODY?.DATA?.COLLECTION ?? doc?.ENVELOPE?.COLLECTION;
  if (!coll || typeof coll !== "object") return [];
  const rows: Array<Record<string, any>> = [];
  for (const [k, v] of Object.entries(coll)) {
    if (k.startsWith("@_") || k === "#text") continue;
    for (const item of asArray(v as any)) {
      const flat = flatten(item);
      rows.push(typeof flat === "object" ? flat : { VALUE: flat });
    }
  }
  return rows;
}
