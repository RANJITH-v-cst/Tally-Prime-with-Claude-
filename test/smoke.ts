import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startMock } from "./mock-tally.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const entry = path.resolve(here, "../src/index.js");

let passed = 0;
let failed = 0;
function check(name: string, cond: unknown, extra?: unknown) {
  if (cond) {
    passed++;
    console.log(`  ok   ${name}`);
  } else {
    failed++;
    console.log(`  FAIL ${name}`, extra !== undefined ? JSON.stringify(extra).slice(0, 600) : "");
  }
}

async function connect(env: Record<string, string>) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [entry],
    env: { ...(process.env as Record<string, string>), ...env },
    stderr: "pipe",
  });
  const client = new Client({ name: "smoke", version: "1.0.0" });
  await client.connect(transport);
  return client;
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const r: any = await client.callTool({ name, arguments: args });
  const text: string = r.content?.[0]?.text ?? "";
  let json: any;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { isError: !!r.isError, text, json };
}

async function main() {
  const mock = await startMock(9100);
  const base = { TALLY_PORT: "9100", TALLY_COMPANY: "Demo Traders", TALLY_CACHE_TTL_SECONDS: "0", TALLY_RETRIES: "0" };

  console.log("\n== read-only server ==");
  const c = await connect({ ...base, TALLY_ALLOW_WRITE: "0" });

  const tools = await c.listTools();
  const names = tools.tools.map((t) => t.name);
  check(`lists tools (${names.length})`, names.length >= 22, names);
  check("create tools registered", names.includes("tally_create_ledger") && names.includes("tally_create_stock_item") && names.includes("tally_create_voucher"), names);
  check("all tools have annotations", tools.tools.every((t) => t.annotations !== undefined));
  const prompts = await c.listPrompts();
  check("prompts registered", prompts.prompts.length === 5, prompts.prompts.map((p) => p.name));
  const res = await c.listResources();
  check("resources registered", res.resources.length >= 2, res.resources.map((r) => r.uri));
  const refRes: any = await c.readResource({ uri: "tally://reference/ledger-fields" });
  check("reference topic resource readable", /BankAccHolderName/.test(refRes.contents[0].text));

  let r = await call(c, "tally_status");
  check("status connected + 2 companies", r.json?.connected && r.json.companiesLoaded === 2 && r.json.writeEnabled === false, r.text);

  r = await call(c, "tally_list_ledgers", { group: "Sundry Debtors" });
  check("ledgers by group", r.json?.total === 2 && r.json.rows[0].group === "Sundry Debtors", r.text);
  check("ledger sign: debit negative", r.json?.rows.find((l: any) => l.name === "ABC Traders")?.closing === -11800);

  r = await call(c, "tally_get_ledger", { name: "ABC Traders" });
  check("get_ledger contact + bank parsed", r.json?.gstin === "33ABCDE1234F1Z5" && r.json.address.includes("Coimbatore") && r.json.pincode === "641001" && r.json.bank?.ifsc === "HDFC0000001", r.text);

  r = await call(c, "tally_list_stock_items", {});
  check("stock items", r.json?.total === 2 && r.json.rows[0].unit === "Nos", r.text);

  const before = mock.state.requests.length;
  r = await call(c, "tally_get_vouchers", { from: "2026-04-01", to: "2026-05-31" });
  check("vouchers across 2 months (chunked)", r.json?.total === 3 && r.json.monthsScanned === 2, r.text);
  check("month chunking = 2 requests", mock.state.requests.length - before === 2);

  r = await call(c, "tally_get_vouchers", { from: "2026-04-01", to: "2026-05-31", voucherType: "Sales", includeItems: true });
  check("voucher type filter + items", r.json?.total === 2 && r.json.rows[0].items[0].item === "Widget", r.text);

  r = await call(c, "tally_get_voucher", { voucherNumber: "2", voucherType: "Sales", from: "2026-04-01", to: "2026-06-30" });
  check("get_voucher by number", Array.isArray(r.json) && r.json[0].party === "XYZ Ltd" && r.json[0].amount === 23600, r.text);

  r = await call(c, "tally_sales_report", { from: "2026-04-01", to: "2026-05-31", layout: "invoice_wise" });
  check("sales invoice_wise: FAMILY + QTY + VALUE", r.json?.rows[0].family === "Sundry Debtors" && r.json.rows[0].qty === 10 && r.json.totalValue === 35400, r.text);
  r = await call(c, "tally_sales_report", { from: "2026-04-01", to: "2026-05-31", layout: "item_wise" });
  check("sales item_wise: ITEM GROUP", r.json?.rows[0].itemGroup === "Products" && r.json.rows[0].amount === 10000, r.text);

  r = await call(c, "tally_sales_analytics", { from: "2026-04-01", to: "2026-05-31", groupBy: "month" });
  check("analytics by month", r.json?.rows.length === 2 && r.json.rows[0].key === "2026-04" && r.json.total === 35400, r.text);
  r = await call(c, "tally_sales_analytics", { from: "2026-04-01", to: "2026-05-31", groupBy: "item_group" });
  check("analytics by item_group", r.json?.rows[0].key === "Products" && r.json.rows[0].value === 30000, r.text);

  r = await call(c, "tally_ledger_statement", { ledger: "ABC Traders", from: "2026-04-01", to: "2026-05-31" });
  check("ledger statement reconciles with Tally closing", r.json?.reconciles === true && r.json.closingComputed === -11800, r.text);
  check("statement running balance", r.json?.rows[1].balance === -11800 && r.json.rows[0].balance === -16800, r.text);

  r = await call(c, "tally_trial_balance", { from: "2026-04-01", to: "2026-05-31", level: "primary" });
  check("trial balance balances (Dr=Cr=50400)", r.json?.balanced === true && r.json.totalDebit === 50400, r.text);
  check("primary group rollup + nature", r.json?.rows.find((g: any) => g.group === "Current Assets")?.nature === "Asset" && r.json.rows.find((g: any) => g.group === "Sales Accounts")?.nature === "Income", r.text);

  r = await call(c, "tally_outstandings", { kind: "receivable", view: "summary" });
  check("outstandings ageing", r.json?.totalPending === -35400 && r.json.rows.find((x: any) => x.party === "ABC Traders")?.["31-60"] === -11800, r.text);

  r = await call(c, "tally_daybook", { from: "2026-04-01", to: "2026-04-30" });
  check("daybook summary", r.json?.summary.length === 2, r.text);

  r = await call(c, "tally_run_collection", { type: "Group", fetch: ["Parent"] });
  check("run_collection (+ &#4; sanitised)", r.json?.total === 7, r.text);
  r = await call(c, "tally_run_collection", { type: "Ledger'; DROP", fetch: ["Parent"] });
  check("run_collection rejects injection-ish type", r.isError, r.text);

  r = await call(c, "tally_export_report", { report: "Balance Sheet" });
  check("export_report parses XML", r.json && JSON.stringify(r.json).includes("Capital Account"), r.text);
  r = await call(c, "tally_export_report", { report: "Nonexistent Report" });
  check("Tally HTTP-200 error surfaced as tool error", r.isError && /Unknown Request/.test(r.text), r.text);
  r = await call(c, "tally_list_ledgers", { company: "No Such Co" });
  check("bad company surfaced clearly", r.isError && /select the requested company/.test(r.text), r.text);

  r = await call(c, "tally_reference", { query: "bank ifsc" });
  check("reference lookup", /IFSCode/.test(r.text));
  r = await call(c, "tally_reference", { query: "timer" });
  check("reference: timer seconds", /seconds/.test(r.text));

  r = await call(c, "tally_create_ledger", { company: "Demo Traders", name: "New Co", parent: "Sundry Debtors" });
  check("write blocked in read-only mode", r.isError && /TALLY_ALLOW_WRITE/.test(r.text), r.text);
  r = await call(c, "tally_create_stock_item", { company: "Demo Traders", name: "New Stock", parent: "Products" });
  check("stock-item write blocked in read-only mode", r.isError && /TALLY_ALLOW_WRITE/.test(r.text), r.text);
  check("no import reached Tally", mock.state.imports.length === 0);

  // concurrency: fire many calls at once; gateway must never see >1 in flight
  await Promise.all([
    call(c, "tally_list_ledgers", {}),
    call(c, "tally_list_stock_items", {}),
    call(c, "tally_get_vouchers", { from: "2026-04-01", to: "2026-05-31" }),
    call(c, "tally_list_companies"),
    call(c, "tally_daybook", { from: "2026-04-01" }),
  ]);
  check("single-threaded gateway never saw concurrent requests", mock.state.maxConcurrent === 1, mock.state.maxConcurrent);
  await c.close();

  console.log("\n== write-enabled server ==");
  const w = await connect({ ...base, TALLY_ALLOW_WRITE: "1", TALLY_ALLOW_DELETE: "0" });
  r = await call(w, "tally_create_ledger", {
    company: "Demo Traders", name: "New & Co <1>", parent: "Sundry Debtors", openingBalance: -500,
    gstin: "33AAAAA0000A1Z5", gstRegistrationType: "Regular", gstTypeOfSupply: "Services", state: "Tamil Nadu",
    address: ["1 St"], pincode: "641001", mobile: "9999999999", contactPerson: "Ravi", billwise: true,
    applicableFrom: "2026-06-01",
  });
  check("create_ledger preview only (no confirm), XML escaped", r.json?.mode?.startsWith("PREVIEW") && r.json.xml.includes("New &amp; Co &lt;1&gt;") && mock.state.imports.length === 0, r.text);
  check("create_ledger XML has GST/address/contact/billwise fields from master exports",
    r.json?.xml?.includes("<GSTAPPLICABLE>Applicable</GSTAPPLICABLE>") &&
      r.json.xml.includes("<LEDGSTREGDETAILS.LIST>") && r.json.xml.includes("<GSTIN>33AAAAA0000A1Z5</GSTIN>") &&
      r.json.xml.includes("<GSTTYPEOFSUPPLY>Services</GSTTYPEOFSUPPLY>") &&
      r.json.xml.includes("<LEDMAILINGDETAILS.LIST>") && r.json.xml.includes("<ADDRESS>1 St</ADDRESS>") &&
      r.json.xml.includes("<LEDGERMOBILE>9999999999</LEDGERMOBILE>") && r.json.xml.includes("<LEDGERCONTACT>Ravi</LEDGERCONTACT>") &&
      r.json.xml.includes("<ISBILLWISEON>Yes</ISBILLWISEON>"), r.text);
  r = await call(w, "tally_create_ledger", { company: "Demo Traders", name: "New Co", parent: "Sundry Debtors", confirm: true });
  check("create_ledger confirmed -> created=1", r.json?.success === true && r.json.created === 1 && mock.state.imports.length === 1, r.text);
  r = await call(w, "tally_create_ledger", { company: "Demo Traders", name: "FAIL-ME", parent: "Nope", confirm: true });
  check("import failure reported (success=false + LINEERROR)", r.json?.success === false && r.json.lineErrors[0].includes("parent group"), r.text);

  const importsBeforeStock = mock.state.imports.length;
  r = await call(w, "tally_create_stock_item", {
    company: "Demo Traders", name: "Widget X", parent: "Products", baseUnit: "Nos",
    openingQty: 10, openingValue: 1000, gstRate: 18, hsnCode: "85044030",
    godown: "Main Location", batchwise: true, costingMethod: "Avg. Cost", valuationMethod: "Avg. Price",
    applicableFrom: "2026-06-01",
  });
  check("create_stock_item preview has GST/HSN/opening/batch XML and sends nothing",
    r.json?.mode?.startsWith("PREVIEW") &&
      r.json.xml.includes('<STOCKITEM NAME="Widget X" ACTION="Create">') &&
      r.json.xml.includes("<BASEUNITS>Nos</BASEUNITS>") &&
      r.json.xml.includes("<OPENINGBALANCE> 10 Nos</OPENINGBALANCE>") &&
      r.json.xml.includes("<OPENINGVALUE>1000</OPENINGVALUE>") &&
      r.json.xml.includes("<GSTTYPEOFSUPPLY>Goods</GSTTYPEOFSUPPLY>") &&
      r.json.xml.includes("<GSTRATEDUTYHEAD>CGST</GSTRATEDUTYHEAD><GSTRATEVALUATIONTYPE>Based on Value</GSTRATEVALUATIONTYPE><GSTRATE>9</GSTRATE>") &&
      r.json.xml.includes("<GSTRATEDUTYHEAD>IGST</GSTRATEDUTYHEAD><GSTRATEVALUATIONTYPE>Based on Value</GSTRATEVALUATIONTYPE><GSTRATE>18</GSTRATE>") &&
      r.json.xml.includes("<HSNCODE>85044030</HSNCODE>") &&
      r.json.xml.includes("<GODOWNNAME>Main Location</GODOWNNAME>") &&
      r.json.xml.includes("<BATCHNAME>Primary Batch</BATCHNAME>") &&
      r.json.xml.includes("<ISBATCHWISEON>Yes</ISBATCHWISEON>") &&
      mock.state.imports.length === importsBeforeStock, r.text);
  r = await call(w, "tally_create_stock_item", { company: "Demo Traders", name: "Bad Stock", openingValue: 100, confirm: true });
  check("openingValue without openingQty rejected before Tally", r.isError && /requires openingQty/.test(r.text) && mock.state.imports.length === importsBeforeStock, r.text);
  r = await call(w, "tally_create_stock_item", { company: "Demo Traders", name: "Widget X", parent: "Products", confirm: true });
  check("create_stock_item confirmed -> created=1", r.json?.success === true && r.json.created === 1 && mock.state.imports.length === importsBeforeStock + 1, r.text);

  r = await call(w, "tally_create_voucher", { company: "Demo Traders", voucherType: "Receipt", date: "2026-06-01", entries: [{ ledger: "Cash", side: "Dr", amount: 1000 }, { ledger: "ABC Traders", side: "Cr", amount: 900 }] });
  check("unbalanced voucher rejected before Tally", r.isError && /does not balance/.test(r.text), r.text);
  const importsBefore = mock.state.imports.length;
  r = await call(w, "tally_create_voucher", {
    company: "Demo Traders", voucherType: "Receipt", date: "2026-06-01", party: "ABC Traders", narration: "R&D <test>",
    entries: [{ ledger: "Cash", side: "Dr", amount: 1000 }, { ledger: "ABC Traders", side: "Cr", amount: 1000 }],
  });
  check("voucher preview: Dr negative / Cr positive, date YYYYMMDD", r.json?.xml.includes("<AMOUNT>-1000</AMOUNT>") && r.json.xml.includes("<AMOUNT>1000</AMOUNT>") && r.json.xml.includes("<DATE>20260601</DATE>") && mock.state.imports.length === importsBefore, r.text);
  r = await call(w, "tally_create_voucher", {
    company: "Demo Traders", voucherType: "Sales", date: "2026-06-02", party: "ABC Traders",
    entries: [{ ledger: "ABC Traders", side: "Dr", amount: 1000 }],
    items: [{ item: "Widget", qty: 1, rate: 1000, ledger: "Sales Account" }], confirm: true,
  });
  check("item invoice balances (party Dr vs items Cr) and imports", r.json?.success === true, r.text);
  check("item invoice XML has inventory + accounting allocation", /ALLINVENTORYENTRIES\.LIST[\s\S]*ACCOUNTINGALLOCATIONS\.LIST/.test(mock.state.imports.at(-1) ?? ""));

  r = await call(w, "tally_import_xml", { xml: `<ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>Vouchers</REPORTNAME><STATICVARIABLES><SVCURRENTCOMPANY>Demo Traders</SVCURRENTCOMPANY></STATICVARIABLES></REQUESTDESC><REQUESTDATA><TALLYMESSAGE><VOUCHER ACTION="Delete" VCHTYPE="Sales"><DATE>20260410</DATE></VOUCHER></TALLYMESSAGE></REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>`, confirm: true });
  check("delete refused without TALLY_ALLOW_DELETE", r.isError && /TALLY_ALLOW_DELETE/.test(r.text), r.text);
  r = await call(w, "tally_import_xml", { xml: `<ENVELOPE><HEADER><TALLYREQUEST>Export</TALLYREQUEST></HEADER></ENVELOPE>` });
  check("import_xml refuses non-import requests", r.isError, r.text);
  r = await call(w, "tally_create_voucher", { company: "Demo Traders", voucherType: "Journal", date: "2026-06-03", entries: [{ ledger: "Cash", side: "Dr", amount: 5 }] });
  check("single-line accounting voucher rejected", r.isError && /at least two/.test(r.text), r.text);
  await w.close();

  console.log("\n== write enabled but no company ==");
  const n = await connect({ TALLY_PORT: "9100", TALLY_ALLOW_WRITE: "1", TALLY_COMPANY: "", TALLY_RETRIES: "0" });
  r = await call(n, "tally_create_voucher", { company: "", voucherType: "Receipt", date: "2026-06-01", entries: [{ ledger: "Cash", side: "Dr", amount: 1 }, { ledger: "X", side: "Cr", amount: 1 }], confirm: true });
  check("writes never assume the active company", r.isError && /explicitly/.test(r.text), r.text);
  await n.close();

  console.log("\n== Tally not running ==");
  const d = await connect({ TALLY_PORT: "9199", TALLY_RETRIES: "0" });
  r = await call(d, "tally_status");
  check("helpful ECONNREFUSED message", r.isError && /ECONNREFUSED/.test(r.text) && /Enable|Server/i.test(r.text), r.text);
  await d.close();

  await mock.close();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
