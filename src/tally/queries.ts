import { config } from "../config.js";
import { cached, postXml } from "./client.js";
import {
  CollectionSpec,
  StaticVars,
  asArray,
  collectionRequest,
  collectionRows,
  flatten,
  monthChunks,
  parseXml,
  reportRequest,
  signedAmount,
  tallyDateToIso,
  text,
  toTallyDate,
} from "./xml.js";

export type Row = Record<string, any>;

export function vars(company?: string, from?: string, to?: string, extra?: Record<string, string>): StaticVars {
  return {
    company: company || config.defaultCompany || undefined,
    from: from ? toTallyDate(from) : undefined,
    to: to ? toTallyDate(to) : undefined,
    extra,
  };
}

export async function runCollection(spec: CollectionSpec, v: StaticVars): Promise<Row[]> {
  const xml = await postXml(collectionRequest(spec, v));
  return collectionRows(parseXml(xml));
}

/* ================= companies ================= */

export async function listCompanies(): Promise<Row[]> {
  return cached("companies", async () => {
    const rows = await runCollection(
      { name: "TallyMcpCompanies", type: "Company", nativeMethods: ["Name", "StartingFrom", "BooksFrom", "EndingAt", "GUID"] },
      {}
    );
    return rows.map((r) => ({
      name: text(r.NAME) || text(r.Name),
      booksFrom: tallyDateToIso(text(r.BOOKSFROM)),
      startingFrom: tallyDateToIso(text(r.STARTINGFROM)),
      guid: text(r.GUID),
    }));
  });
}

/* ================= masters ================= */

const LEDGER_BASE = ["Parent", "OpeningBalance", "ClosingBalance"];
const LEDGER_CONTACT = [
  "PartyGSTIN",
  "GSTRegistrationType",
  "LedStateName",
  "LedgerContact",
  "LedgerPhone",
  "LedgerMobile",
  "Email",
  "LedMailingDetails.Address",
  "LedMailingDetails.PinCode",
];
// Field names confirmed in Developer Mode (see reference.ts): bank details of a ledger master.
const LEDGER_BANK = ["BankAccHolderName", "BankDetails", "IFSCode", "PaymentDetails.BankBranchName"];

export interface LedgerOpts {
  company?: string;
  group?: string;
  search?: string;
  from?: string;
  to?: string;
  contact?: boolean;
  bank?: boolean;
  extraFields?: string[];
}

export function normaliseLedger(r: Row) {
  const mailing = asArray(r["LEDMAILINGDETAILS.LIST"] ?? r.LEDMAILINGDETAILS);
  // Real shape: LEDMAILINGDETAILS.LIST > ADDRESS.LIST > ADDRESS (one element per address line)
  const addr = mailing
    .flatMap((m: any) => {
      const al = m?.["ADDRESS.LIST"];
      return asArray(al?.ADDRESS ?? (typeof al === "string" ? al : undefined) ?? m?.ADDRESS);
    })
    .map((a: any) => (typeof a === "string" ? a : text(a)))
    .filter(Boolean);
  const pin = mailing.map((m: any) => text(m?.PINCODE)).find(Boolean) ?? "";
  const out: Row = {
    name: text(r.NAME),
    group: text(r.PARENT),
    opening: signedAmount(r.OPENINGBALANCE),
    closing: signedAmount(r.CLOSINGBALANCE),
  };
  if (r.PARTYGSTIN !== undefined) {
    out.gstin = text(r.PARTYGSTIN);
    out.gstType = text(r.GSTREGISTRATIONTYPE);
    out.state = text(r.LEDSTATENAME);
    out.contactPerson = text(r.LEDGERCONTACT);
    out.phone = text(r.LEDGERPHONE);
    out.mobile = text(r.LEDGERMOBILE);
    out.email = text(r.EMAIL);
    out.address = addr.join(", ");
    out.pincode = pin;
  }
  if (r.IFSCODE !== undefined || r.BANKACCHOLDERNAME !== undefined) {
    out.bank = {
      holder: text(r.BANKACCHOLDERNAME),
      accountNumber: text(r.BANKDETAILS),
      ifsc: text(r.IFSCODE),
      branch: text(r["PAYMENTDETAILS.LIST"]?.BANKBRANCHNAME ?? r.BANKBRANCHNAME),
    };
  }
  return out;
}

export async function listLedgers(o: LedgerOpts): Promise<Row[]> {
  const fetch = [...LEDGER_BASE, ...(o.contact ? LEDGER_CONTACT : []), ...(o.bank ? LEDGER_BANK : []), ...(o.extraFields ?? [])];
  const spec: CollectionSpec = { name: "TallyMcpLedgers", type: "Ledger", fetch };
  if (o.group) {
    spec.childOf = o.group;
    spec.belongsTo = true;
  }
  const key = `ledgers|${o.company}|${o.group}|${o.from}|${o.to}|${fetch.join(",")}`;
  const rows = await cached(key, () => runCollection(spec, vars(o.company, o.from, o.to)));
  let out = rows.map(normaliseLedger);
  if (o.search) {
    const s = o.search.toLowerCase();
    out = out.filter((l) => String(l.name).toLowerCase().includes(s));
  }
  return out;
}

export async function listGroups(company?: string): Promise<Array<{ name: string; parent: string; reserved: string }>> {
  return cached(`groups|${company}`, async () => {
    const rows = await runCollection({ name: "TallyMcpGroups", type: "Group", fetch: ["Parent"] }, vars(company));
    return rows.map((r) => ({
      name: text(r.NAME),
      parent: text(r.PARENT).replace(/^\s*Primary\s*$/i, ""),
      reserved: text(r.RESERVEDNAME),
    }));
  });
}

export interface StockOpts {
  company?: string;
  group?: string;
  search?: string;
  from?: string;
  to?: string;
  hsn?: boolean;
}

export async function listStockItems(o: StockOpts): Promise<Row[]> {
  const spec: CollectionSpec = {
    name: "TallyMcpStock",
    type: "Stock Item",
    fetch: ["Parent", "Category", "BaseUnits", "OpeningBalance", "OpeningValue", "ClosingBalance", "ClosingValue", "ClosingRate"],
  };
  if (o.hsn) spec.compute = { HSNCode: '$$GetInfoFromHierarchy:$Name:"Stock Item":"HSNCode":$$MachineDate:"GST"' };
  if (o.group) {
    spec.childOf = o.group;
    spec.belongsTo = true;
  }
  const rows = await cached(`stock|${o.company}|${o.group}|${o.from}|${o.to}|${o.hsn}`, () => runCollection(spec, vars(o.company, o.from, o.to)));
  let out = rows.map((r) => ({
    name: text(r.NAME),
    group: text(r.PARENT),
    category: text(r.CATEGORY),
    unit: text(r.BASEUNITS),
    openingQty: text(r.OPENINGBALANCE),
    openingValue: signedAmount(r.OPENINGVALUE),
    closingQty: text(r.CLOSINGBALANCE),
    closingValue: signedAmount(r.CLOSINGVALUE),
    closingRate: text(r.CLOSINGRATE),
    ...(o.hsn ? { hsn: text(r.HSNCODE) } : {}),
  }));
  if (o.search) {
    const s = o.search.toLowerCase();
    out = out.filter((i) => i.name.toLowerCase().includes(s));
  }
  return out;
}

/** Name -> parent lookup maps, used to enrich vouchers (party "family" group, item group). */
export async function ledgerParentMap(company?: string): Promise<Map<string, string>> {
  return cached(`ledgerParent|${company}`, async () => {
    const rows = await runCollection({ name: "TallyMcpLedParent", type: "Ledger", fetch: ["Parent"] }, vars(company));
    return new Map(rows.map((r) => [text(r.NAME), text(r.PARENT)] as [string, string]));
  });
}

export async function stockParentMap(company?: string): Promise<Map<string, string>> {
  return cached(`stockParent|${company}`, async () => {
    const rows = await runCollection({ name: "TallyMcpStkParent", type: "Stock Item", fetch: ["Parent"] }, vars(company));
    return new Map(rows.map((r) => [text(r.NAME), text(r.PARENT)] as [string, string]));
  });
}

export async function listMasters(type: string, fetch: string[], company?: string, search?: string): Promise<Row[]> {
  const rows = await runCollection({ name: "TallyMcpMasters", type, fetch }, vars(company));
  const out = rows.map((r) => ({ name: text(r.NAME), ...Object.fromEntries(Object.entries(r).filter(([k]) => k !== "NAME").map(([k, v]) => [k.toLowerCase(), typeof v === "string" ? v : flatten(v)])) }));
  if (!search) return out;
  const s = search.toLowerCase();
  return out.filter((r) => String(r.name).toLowerCase().includes(s));
}

/* ================= vouchers ================= */

export interface VoucherEntry {
  ledger: string;
  amount: number; // signed: Dr negative, Cr positive (Tally convention)
  side: "Dr" | "Cr";
}
export interface VoucherItem {
  item: string;
  qty: string;
  rate: string;
  amount: number;
  discount: string;
  godown: string;
  ledger: string;
}
export interface Voucher {
  date: string;
  number: string;
  type: string;
  party: string;
  narration: string;
  reference: string;
  cancelled: boolean;
  optional: boolean;
  amount: number;
  guid: string;
  ledgerEntries: VoucherEntry[];
  items: VoucherItem[];
}

const VOUCHER_FETCH = [
  "Date",
  "VoucherNumber",
  "VoucherTypeName",
  "PartyLedgerName",
  "Narration",
  "Reference",
  "IsCancelled",
  "IsOptional",
  "GUID",
  "AllLedgerEntries.LedgerName",
  "AllLedgerEntries.Amount",
  "AllLedgerEntries.IsDeemedPositive",
];
const VOUCHER_ITEM_FETCH = [
  "AllInventoryEntries.StockItemName",
  "AllInventoryEntries.Rate",
  "AllInventoryEntries.Amount",
  "AllInventoryEntries.BilledQty",
  "AllInventoryEntries.ActualQty",
  "AllInventoryEntries.Discount",
  "AllInventoryEntries.BatchAllocations.GodownName",
  "AllInventoryEntries.AccountingAllocations.LedgerName",
];

export function normaliseVoucher(r: Row, withItems: boolean): Voucher {
  const le = [...asArray(r["ALLLEDGERENTRIES.LIST"]), ...asArray(r["LEDGERENTRIES.LIST"])].map((e: any) => {
    const amt = signedAmount(e?.AMOUNT);
    return { ledger: text(e?.LEDGERNAME), amount: amt, side: (amt < 0 ? "Dr" : "Cr") as "Dr" | "Cr" };
  });
  const items: VoucherItem[] = withItems
    ? [...asArray(r["ALLINVENTORYENTRIES.LIST"]), ...asArray(r["INVENTORYENTRIES.LIST"])].map((e: any) => ({
        item: text(e?.STOCKITEMNAME),
        qty: text(e?.BILLEDQTY) || text(e?.ACTUALQTY),
        rate: text(e?.RATE),
        amount: signedAmount(e?.AMOUNT),
        discount: text(e?.DISCOUNT),
        godown: text(asArray(e?.["BATCHALLOCATIONS.LIST"])[0]?.GODOWNNAME),
        ledger: text(asArray(e?.["ACCOUNTINGALLOCATIONS.LIST"])[0]?.LEDGERNAME),
      }))
    : [];
  const party = text(r.PARTYLEDGERNAME);
  const partyEntry = le.find((e) => e.ledger === party);
  const amount = partyEntry ? Math.abs(partyEntry.amount) : le.filter((e) => e.amount < 0).reduce((s, e) => s + Math.abs(e.amount), 0);
  return {
    date: tallyDateToIso(text(r.DATE)),
    number: text(r.VOUCHERNUMBER),
    type: text(r.VOUCHERTYPENAME),
    party,
    narration: text(r.NARRATION),
    reference: text(r.REFERENCE),
    cancelled: /^yes$/i.test(text(r.ISCANCELLED)),
    optional: /^yes$/i.test(text(r.ISOPTIONAL)),
    amount,
    guid: text(r.GUID),
    ledgerEntries: le,
    items,
  };
}

export interface VoucherQuery {
  company?: string;
  from: string;
  to: string;
  voucherType?: string;
  party?: string;
  ledger?: string;
  numberContains?: string;
  narrationContains?: string;
  includeItems?: boolean;
  includeCancelled?: boolean;
  minAmount?: number;
  maxAmount?: number;
  maxRows?: number;
}

export interface VoucherResult {
  vouchers: Voucher[];
  truncated: boolean;
  chunks: number;
}

export async function getVouchers(q: VoucherQuery): Promise<VoucherResult> {
  const from = toTallyDate(q.from);
  const to = toTallyDate(q.to);
  const limit = Math.min(q.maxRows ?? config.maxRows, config.maxRows * 5);
  const chunks = monthChunks(from, to);
  const fetch = [...VOUCHER_FETCH, ...(q.includeItems ? VOUCHER_ITEM_FETCH : [])];
  const out: Voucher[] = [];
  let truncated = false;
  for (const c of chunks) {
    const spec: CollectionSpec = { name: "TallyMcpVouchers", type: "Voucher", fetch };
    if (q.voucherType) {
      spec.childOf = q.voucherType;
      spec.belongsTo = true;
    }
    const rows = await runCollection(spec, vars(q.company, c.from, c.to));
    for (const r of rows) {
      const v = normaliseVoucher(r, !!q.includeItems);
      if (!q.includeCancelled && v.cancelled) continue;
      if (q.party && !v.party.toLowerCase().includes(q.party.toLowerCase())) continue;
      if (q.ledger && !v.ledgerEntries.some((e) => e.ledger.toLowerCase() === q.ledger!.toLowerCase())) continue;
      if (q.numberContains && !v.number.toLowerCase().includes(q.numberContains.toLowerCase())) continue;
      if (q.narrationContains && !v.narration.toLowerCase().includes(q.narrationContains.toLowerCase())) continue;
      if (q.minAmount !== undefined && v.amount < q.minAmount) continue;
      if (q.maxAmount !== undefined && v.amount > q.maxAmount) continue;
      out.push(v);
      if (out.length >= limit) {
        truncated = true;
        break;
      }
    }
    if (truncated) break;
  }
  out.sort((a, b) => (a.date === b.date ? a.number.localeCompare(b.number, undefined, { numeric: true }) : a.date.localeCompare(b.date)));
  return { vouchers: out, truncated, chunks: chunks.length };
}

/* ================= group roll-ups ================= */

const NATURE: Record<string, "Asset" | "Liability" | "Income" | "Expense"> = {
  "capital account": "Liability",
  "loans (liability)": "Liability",
  "current liabilities": "Liability",
  "branch / divisions": "Liability",
  "suspense a/c": "Liability",
  "fixed assets": "Asset",
  investments: "Asset",
  "current assets": "Asset",
  "misc. expenses (asset)": "Asset",
  "sales accounts": "Income",
  "direct incomes": "Income",
  "indirect incomes": "Income",
  "purchase accounts": "Expense",
  "direct expenses": "Expense",
  "indirect expenses": "Expense",
};

export async function groupResolver(company?: string) {
  const groups = await listGroups(company);
  const byName = new Map(groups.map((g) => [g.name, g]));
  return (groupName: string) => {
    const chain: string[] = [];
    let cur = groupName;
    let guard = 0;
    while (cur && guard++ < 25) {
      chain.push(cur);
      const g = byName.get(cur);
      if (!g || !g.parent) break;
      cur = g.parent;
    }
    const primary = chain[chain.length - 1] ?? groupName;
    const pg = byName.get(primary);
    const key = (pg?.reserved || primary).toLowerCase();
    return { primary, chain, nature: NATURE[key] ?? NATURE[primary.toLowerCase()] ?? null };
  };
}

/* ================= bills (outstanding) ================= */

export interface Bill {
  date: string;
  ref: string;
  party: string;
  pending: number;
  dueOn: string;
  overdueDays: number;
}

export async function getBills(kind: "receivable" | "payable", asOn?: string, company?: string): Promise<Bill[]> {
  const report = kind === "receivable" ? "Bills Receivable" : "Bills Payable";
  const xml = await postXml(reportRequest(report, vars(company, undefined, asOn, { ExplodeFlag: "Yes" })), { timeoutMs: config.timeoutMs * 2 });
  const env = parseXml(xml)?.ENVELOPE ?? {};
  const fixed = asArray<any>(env.BILLFIXED);
  const cl = asArray<any>(env.BILLCL);
  const due = asArray<any>(env.BILLDUE);
  const over = asArray<any>(env.BILLOVERDUE);
  return fixed.map((f, i) => ({
    date: text(f.BILLDATE),
    ref: text(f.BILLREF),
    party: text(f.BILLPARTY),
    pending: signedAmount(cl[i]),
    dueOn: text(due[i]),
    overdueDays: Number.parseInt(text(over[i]), 10) || 0,
  }));
}
