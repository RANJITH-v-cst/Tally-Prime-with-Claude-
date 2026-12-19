import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { config } from "../config.js";
import { clearCache, postXml } from "../tally/client.js";
import { esc, parseXml, toTallyDate } from "../tally/xml.js";
import { DESTRUCTIVE, WRITE, guard, isoDate, ok, round2 } from "./helpers.js";

/* ---------- guard rails ---------- */

function requireWriteMode(companyName: string | undefined): string {
  if (!config.allowWrite) {
    throw new Error("Write tools are disabled. Set TALLY_ALLOW_WRITE=1 in the server environment to enable them (read-only by default).");
  }
  const c = companyName || config.defaultCompany;
  if (!c) throw new Error("Writes must name the company explicitly ('company' argument or TALLY_COMPANY). The active company is never assumed for writes.");
  return c;
}

function importEnvelope(companyName: string, reportName: string, messageXml: string): string {
  return (
    `<ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><BODY><IMPORTDATA>` +
    `<REQUESTDESC><REPORTNAME>${esc(reportName)}</REPORTNAME><STATICVARIABLES><SVCURRENTCOMPANY>${esc(companyName)}</SVCURRENTCOMPANY></STATICVARIABLES></REQUESTDESC>` +
    `<REQUESTDATA><TALLYMESSAGE xmlns:UDF="TallyUDF">${messageXml}</TALLYMESSAGE></REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>`
  );
}

async function sendImport(xml: string) {
  const resp = await postXml(xml, { allowTallyError: true, retries: 0 });
  const parsed = parseXml(resp);
  const r = parsed?.ENVELOPE?.BODY?.DATA?.IMPORTRESULT ?? parsed?.ENVELOPE?.RESPONSE ?? parsed?.RESPONSE ?? parsed?.ENVELOPE ?? {};
  const pick = (k: string) => (r?.[k] !== undefined ? Number(typeof r[k] === "object" ? r[k]["#text"] : r[k]) : undefined);
  const lineErrors = [...resp.matchAll(/<LINEERROR>([\s\S]*?)<\/LINEERROR>/gi)].map((m) => m[1].trim());
  const result = { created: pick("CREATED"), altered: pick("ALTERED"), deleted: pick("DELETED"), cancelled: pick("CANCELLED"), errors: pick("ERRORS"), exceptions: pick("EXCEPTIONS"), lineErrors };
  const failed = (result.errors ?? 0) > 0 || (result.exceptions ?? 0) > 0 || lineErrors.length > 0;
  clearCache();
  return { success: !failed, ...result, rawResponse: failed ? resp.slice(0, 2000) : undefined };
}

const preview = (xml: string) => ({
  mode: "PREVIEW ONLY - nothing was sent to Tally",
  next: "Review the XML. Call again with confirm=true to import.",
  xml,
});

/* ---------- tools ---------- */

export function registerWriteTools(server: McpServer) {
  server.registerTool(
    "tally_create_ledger",
    {
      title: "Create a ledger (guarded write)",
      description:
        "Create a ledger master. Needs TALLY_ALLOW_WRITE=1, an explicit company, and confirm=true; without confirm it only returns the XML preview. Existing names are NOT overwritten (Tally rejects duplicates). Opening balance: positive = Cr, negative = Dr. Supports GST registration details, mailing address, contacts and bill-wise tracking (field names taken from TallyPrime master exports).",
      inputSchema: {
        company: z.string().describe("Exact company name (required for writes)"),
        name: z.string(),
        parent: z.string().describe("Existing group, e.g. 'Sundry Debtors'"),
        openingBalance: z.number().default(0).describe("Positive = Cr, negative = Dr"),
        gstin: z.string().optional(),
        gstRegistrationType: z.enum(["Regular", "Composition", "Unregistered", "Consumer", "Unknown"]).optional(),
        gstTypeOfSupply: z.enum(["Goods", "Services"]).optional().describe("GST supply type from the Tally master export"),
        state: z.string().optional().describe("State name, used as place of supply in GST details"),
        address: z.array(z.string()).default([]).describe("Mailing address lines"),
        pincode: z.string().optional(),
        phone: z.string().optional(),
        mobile: z.string().optional(),
        contactPerson: z.string().optional(),
        email: z.string().optional(),
        country: z.string().default("India"),
        billwise: z.boolean().default(false).describe("Enable bill-by-bill tracking"),
        narration: z.string().default(""),
        applicableFrom: isoDate("Effective date for GST / mailing details").optional().describe("Defaults to today"),
        confirm: z.boolean().default(false),
      },
      annotations: WRITE,
    },
    async (a) =>
      guard(async () => {
        const c = requireWriteMode(a.company);
        const eff = a.applicableFrom ? toTallyDate(a.applicableFrom) : new Date().toISOString().slice(0, 10).replace(/-/g, "");
        const addr = a.address.length
          ? `<LEDMAILINGDETAILS.LIST><APPLICABLEFROM>${eff}</APPLICABLEFROM><MAILINGNAME>${esc(a.name)}</MAILINGNAME>` +
            `<ADDRESS.LIST TYPE="String">${a.address.map((l) => `<ADDRESS>${esc(l)}</ADDRESS>`).join("")}</ADDRESS.LIST>` +
            (a.pincode ? `<PINCODE>${esc(a.pincode)}</PINCODE>` : "") +
            (a.state ? `<STATE>${esc(a.state)}</STATE>` : "") +
            `<COUNTRY>${esc(a.country)}</COUNTRY></LEDMAILINGDETAILS.LIST>`
          : "";
        const gstDetail =
          a.gstin || a.gstRegistrationType || a.state
            ? `<LEDGSTREGDETAILS.LIST><APPLICABLEFROM>${eff}</APPLICABLEFROM>` +
              (a.gstRegistrationType ? `<GSTREGISTRATIONTYPE>${esc(a.gstRegistrationType)}</GSTREGISTRATIONTYPE>` : "") +
              (a.state ? `<STATE>${esc(a.state)}</STATE><PLACEOFSUPPLY>${esc(a.state)}</PLACEOFSUPPLY>` : "") +
              (a.gstin ? `<GSTIN>${esc(a.gstin)}</GSTIN>` : "") +
              `</LEDGSTREGDETAILS.LIST>`
            : "";
        const contact =
          a.contactPerson || a.phone
            ? `<CONTACTDETAILS.LIST>` +
              (a.contactPerson ? `<NAME>${esc(a.contactPerson)}</NAME>` : "") +
              (a.phone ? `<PHONENUMBER>${esc(a.phone)}</PHONENUMBER>` : "") +
              `<COUNTRYISDCODE>+91</COUNTRYISDCODE></CONTACTDETAILS.LIST>`
            : "";
        const msg =
          `<LEDGER NAME="${esc(a.name)}" ACTION="Create"><NAME>${esc(a.name)}</NAME><PARENT>${esc(a.parent)}</PARENT>` +
          `<OPENINGBALANCE>${a.openingBalance}</OPENINGBALANCE>` +
          `<ISBILLWISEON>${a.billwise ? "Yes" : "No"}</ISBILLWISEON>` +
          (a.gstin || a.gstRegistrationType || a.gstTypeOfSupply ? "<GSTAPPLICABLE>Applicable</GSTAPPLICABLE>" : "") +
          (a.gstin ? `<PARTYGSTIN>${esc(a.gstin)}</PARTYGSTIN>` : "") +
          (a.gstRegistrationType ? `<GSTREGISTRATIONTYPE>${esc(a.gstRegistrationType)}</GSTREGISTRATIONTYPE>` : "") +
          (a.gstTypeOfSupply ? `<GSTTYPEOFSUPPLY>${esc(a.gstTypeOfSupply)}</GSTTYPEOFSUPPLY>` : "") +
          (a.state ? `<LEDSTATENAME>${esc(a.state)}</LEDSTATENAME>` : "") +
          (a.phone ? `<LEDGERPHONE>${esc(a.phone)}</LEDGERPHONE>` : "") +
          (a.mobile ? `<LEDGERMOBILE>${esc(a.mobile)}</LEDGERMOBILE>` : "") +
          (a.contactPerson ? `<LEDGERCONTACT>${esc(a.contactPerson)}</LEDGERCONTACT>` : "") +
          (a.email ? `<EMAIL>${esc(a.email)}</EMAIL>` : "") +
          (a.narration ? `<NARRATION>${esc(a.narration)}</NARRATION>` : "") +
          addr + gstDetail + contact +
          `</LEDGER>`;
        const xml = importEnvelope(c, "All Masters", msg);
        if (!a.confirm) return ok(preview(xml));
        return ok(await sendImport(xml));
      })
  );

  server.registerTool(
    "tally_create_voucher",
    {
      title: "Create a voucher (guarded write)",
      description:
        "Create an accounting voucher (Receipt, Payment, Journal, Contra, Sales/Purchase in accounting-invoice mode) or an item invoice. Needs TALLY_ALLOW_WRITE=1, explicit company and confirm=true; without confirm you only get the XML preview. Entries must balance (total Dr = total Cr) or the call is rejected before reaching Tally. Ledgers, stock items and voucher type must already exist. Voucher numbering: leave voucherNumber empty to let Tally auto-number.",
      inputSchema: {
        company: z.string().describe("Exact company name (required for writes)"),
        voucherType: z.string().describe("Existing voucher type, e.g. Receipt"),
        date: isoDate("Voucher date"),
        voucherNumber: z.string().optional(),
        party: z.string().optional().describe("Party ledger name (PartyLedgerName)"),
        narration: z.string().default(""),
        reference: z.string().optional(),
        entries: z
          .array(z.object({ ledger: z.string(), side: z.enum(["Dr", "Cr"]), amount: z.number().positive() }))
          .min(1)
          .describe("Ledger lines. Sum of Dr must equal sum of Cr. Accounting vouchers need 2+ lines. For item invoices give the party line plus any tax/round-off lines here; the sales/purchase ledger comes from the item lines."),
        items: z
          .array(
            z.object({
              item: z.string(),
              qty: z.number().positive(),
              unit: z.string().default("Nos"),
              rate: z.number().nonnegative(),
              ledger: z.string().describe("Sales/Purchase ledger for this line"),
              godown: z.string().optional(),
              amount: z.number().optional().describe("Defaults to qty x rate"),
            })
          )
          .default([])
          .describe("Item lines (item invoice). Their amounts take part in the Dr = Cr balance check on the opposite side of the party."),
        isInvoice: z.boolean().default(false),
        confirm: z.boolean().default(false),
      },
      annotations: WRITE,
    },
    async (a) =>
      guard(async () => {
        const c = requireWriteMode(a.company);
        if (a.items.length === 0 && a.entries.length < 2) throw new Error("An accounting voucher needs at least two ledger entries (one Dr, one Cr).");
        const itemTotal = a.items.reduce((s, i) => s + (i.amount ?? i.qty * i.rate), 0);
        const dr = a.entries.filter((e) => e.side === "Dr").reduce((s, e) => s + e.amount, 0);
        const cr = a.entries.filter((e) => e.side === "Cr").reduce((s, e) => s + e.amount, 0);
        // Item lines sit on the opposite side to the party line (Sales: party Dr, items Cr; Purchase: party Cr, items Dr).
        const partyEntry = a.entries.find((e) => e.ledger === a.party);
        const itemsSide: "Dr" | "Cr" = partyEntry ? (partyEntry.side === "Dr" ? "Cr" : "Dr") : "Cr";
        const totalDr = dr + (itemsSide === "Dr" ? itemTotal : 0);
        const totalCr = cr + (itemsSide === "Cr" ? itemTotal : 0);
        if (Math.abs(totalDr - totalCr) > 0.01) {
          throw new Error(`Voucher does not balance: Dr ${round2(totalDr)} vs Cr ${round2(totalCr)} (difference ${round2(totalDr - totalCr)}). Nothing was sent.`);
        }
        const isInv = a.isInvoice || a.items.length > 0;
        const ledgerLine = (e: { ledger: string; side: "Dr" | "Cr"; amount: number }) =>
          `<ALLLEDGERENTRIES.LIST><LEDGERNAME>${esc(e.ledger)}</LEDGERNAME><ISDEEMEDPOSITIVE>${e.side === "Dr" ? "Yes" : "No"}</ISDEEMEDPOSITIVE>` +
          `<ISPARTYLEDGER>${e.ledger === a.party ? "Yes" : "No"}</ISPARTYLEDGER><AMOUNT>${e.side === "Dr" ? -e.amount : e.amount}</AMOUNT></ALLLEDGERENTRIES.LIST>`;
        const itemLine = (i: (typeof a.items)[number]) => {
          const amt = i.amount ?? i.qty * i.rate;
          const deemed = itemsSide === "Dr" ? "Yes" : "No";
          const signed = itemsSide === "Dr" ? -amt : amt;
          return (
            `<ALLINVENTORYENTRIES.LIST><STOCKITEMNAME>${esc(i.item)}</STOCKITEMNAME><ISDEEMEDPOSITIVE>${deemed}</ISDEEMEDPOSITIVE>` +
            `<RATE>${i.rate}/${esc(i.unit)}</RATE><AMOUNT>${signed}</AMOUNT><ACTUALQTY>${i.qty} ${esc(i.unit)}</ACTUALQTY><BILLEDQTY>${i.qty} ${esc(i.unit)}</BILLEDQTY>` +
            `<BATCHALLOCATIONS.LIST>${i.godown ? `<GODOWNNAME>${esc(i.godown)}</GODOWNNAME>` : ""}<BATCHNAME>Primary Batch</BATCHNAME><AMOUNT>${signed}</AMOUNT><ACTUALQTY>${i.qty} ${esc(i.unit)}</ACTUALQTY><BILLEDQTY>${i.qty} ${esc(i.unit)}</BILLEDQTY></BATCHALLOCATIONS.LIST>` +
            `<ACCOUNTINGALLOCATIONS.LIST><LEDGERNAME>${esc(i.ledger)}</LEDGERNAME><ISDEEMEDPOSITIVE>${deemed}</ISDEEMEDPOSITIVE><AMOUNT>${signed}</AMOUNT></ACCOUNTINGALLOCATIONS.LIST></ALLINVENTORYENTRIES.LIST>`
          );
        };
        const msg =
          `<VOUCHER VCHTYPE="${esc(a.voucherType)}" ACTION="Create" OBJVIEW="${isInv && a.items.length ? "Invoice Voucher View" : "Accounting Voucher View"}">` +
          `<DATE>${toTallyDate(a.date)}</DATE><VOUCHERTYPENAME>${esc(a.voucherType)}</VOUCHERTYPENAME>` +
          (a.voucherNumber ? `<VOUCHERNUMBER>${esc(a.voucherNumber)}</VOUCHERNUMBER>` : "") +
          (a.party ? `<PARTYLEDGERNAME>${esc(a.party)}</PARTYLEDGERNAME>` : "") +
          (a.reference ? `<REFERENCE>${esc(a.reference)}</REFERENCE>` : "") +
          (a.narration ? `<NARRATION>${esc(a.narration)}</NARRATION>` : "") +
          (isInv && a.items.length ? `<ISINVOICE>Yes</ISINVOICE>` : "") +
          a.entries.map(ledgerLine).join("") +
          a.items.map(itemLine).join("") +
          `</VOUCHER>`;
        const xml = importEnvelope(c, "Vouchers", msg);
        if (!a.confirm) return ok(preview(xml));
        return ok(await sendImport(xml));
      })
  );

  server.registerTool(
    "tally_create_stock_item",
    {
      title: "Create a stock item (guarded write)",
      description:
        "Create a stock item master. Needs TALLY_ALLOW_WRITE=1, an explicit company and confirm=true; without confirm you only get the XML preview. Field names follow TallyPrime stock-item exports: Parent, Category, BaseUnits, opening balance, GST rate details (IGST splits into CGST/SGST), HSN and batch/godown allocations. The stock group, category, unit and godown must already exist. Existing names are NOT overwritten (Tally rejects duplicates).",
      inputSchema: {
        company: z.string().describe("Exact company name (required for writes)"),
        name: z.string(),
        parent: z.string().default("Primary").describe("Existing stock group"),
        category: z.string().default("Not Applicable").describe("Existing stock category"),
        baseUnit: z.string().default("Nos").describe("Existing unit, e.g. Nos, Kgs, Bag"),
        openingQty: z.number().optional().describe("Opening quantity in baseUnit"),
        openingValue: z.number().optional().describe("Opening value; requires openingQty"),
        gstRate: z.number().nonnegative().optional().describe("IGST rate in percent; CGST and SGST are set to half"),
        gstTypeOfSupply: z.enum(["Goods", "Services"]).default("Goods").describe("GST supply type from the Tally master export"),
        hsnCode: z.string().optional(),
        godown: z.string().optional(),
        batch: z.string().default("Primary Batch"),
        batchwise: z.boolean().default(false).describe("Track batches"),
        costingMethod: z.string().optional().describe("e.g. Avg. Cost"),
        valuationMethod: z.string().optional().describe("e.g. Avg. Price"),
        narration: z.string().default(""),
        applicableFrom: isoDate("Effective date for GST / HSN details").optional().describe("Defaults to today"),
        confirm: z.boolean().default(false),
      },
      annotations: WRITE,
    },
    async (a) =>
      guard(async () => {
        const c = requireWriteMode(a.company);
        if (a.openingValue !== undefined && a.openingQty === undefined) throw new Error("openingValue requires openingQty. Nothing was sent.");
        const eff = a.applicableFrom ? toTallyDate(a.applicableFrom) : new Date().toISOString().slice(0, 10).replace(/-/g, "");
        const opening =
          a.openingQty !== undefined
            ? `<OPENINGBALANCE> ${a.openingQty} ${esc(a.baseUnit)}</OPENINGBALANCE>` +
              (a.openingValue !== undefined ? `<OPENINGVALUE>${a.openingValue}</OPENINGVALUE>` : "")
            : "";
        const rateRow = (head: string, rate: number) =>
          `<RATEDETAILS.LIST><GSTRATEDUTYHEAD>${head}</GSTRATEDUTYHEAD><GSTRATEVALUATIONTYPE>Based on Value</GSTRATEVALUATIONTYPE><GSTRATE>${rate}</GSTRATE></RATEDETAILS.LIST>`;
        const half = round2((a.gstRate ?? 0) / 2);
        const gst =
          a.gstRate !== undefined
            ? `<GSTAPPLICABLE>Applicable</GSTAPPLICABLE><GSTDETAILS.LIST><APPLICABLEFROM>${eff}</APPLICABLEFROM><CALCULATIONTYPE>On Value</CALCULATIONTYPE><TAXABILITY>Taxable</TAXABILITY><STATEWISEDETAILS.LIST><STATENAME>Any</STATENAME>${rateRow("CGST", half)}${rateRow("SGST/UTGST", half)}${rateRow("IGST", a.gstRate)}</STATEWISEDETAILS.LIST></GSTDETAILS.LIST>`
            : "<GSTAPPLICABLE>Not Applicable</GSTAPPLICABLE>";
        const hsn = a.hsnCode
          ? `<HSNDETAILS.LIST><APPLICABLEFROM>${eff}</APPLICABLEFROM><HSNCODE>${esc(a.hsnCode)}</HSNCODE><SRCOFHSNDETAILS>Specify Details Here</SRCOFHSNDETAILS></HSNDETAILS.LIST>`
          : "";
        const batchAlloc =
          a.godown || a.batch !== "Primary Batch" || a.openingQty !== undefined
            ? `<BATCHALLOCATIONS.LIST>${a.godown ? `<GODOWNNAME>${esc(a.godown)}</GODOWNNAME>` : ""}<BATCHNAME>${esc(a.batch)}</BATCHNAME>${opening}</BATCHALLOCATIONS.LIST>`
            : "";
        const msg =
          `<STOCKITEM NAME="${esc(a.name)}" ACTION="Create"><NAME>${esc(a.name)}</NAME><PARENT>${esc(a.parent)}</PARENT>` +
          `<CATEGORY>${esc(a.category)}</CATEGORY><BASEUNITS>${esc(a.baseUnit)}</BASEUNITS>` +
          `<GSTTYPEOFSUPPLY>${esc(a.gstTypeOfSupply)}</GSTTYPEOFSUPPLY>` +
          (a.batchwise ? "<ISBATCHWISEON>Yes</ISBATCHWISEON>" : "") +
          (a.costingMethod ? `<COSTINGMETHOD>${esc(a.costingMethod)}</COSTINGMETHOD>` : "") +
          (a.valuationMethod ? `<VALUATIONMETHOD>${esc(a.valuationMethod)}</VALUATIONMETHOD>` : "") +
          (a.narration ? `<NARRATION>${esc(a.narration)}</NARRATION>` : "") +
          opening + gst + hsn + batchAlloc +
          `</STOCKITEM>`;
        const xml = importEnvelope(c, "All Masters", msg);
        if (!a.confirm) return ok(preview(xml));
        return ok(await sendImport(xml));
      })
  );

  server.registerTool(
    "tally_import_xml",
    {
      title: "Import raw Tally XML (guarded, advanced)",
      description:
        "Send a complete Tally <ENVELOPE> import request as-is (masters, vouchers, alterations). Needs TALLY_ALLOW_WRITE=1 and confirm=true. Requests containing ACTION=\"Delete\" are refused unless TALLY_ALLOW_DELETE=1 is also set. Without confirm you get a dry-run summary only. Back up the company before bulk imports.",
      inputSchema: {
        xml: z.string().min(20).describe("Full request XML starting with <ENVELOPE>"),
        confirm: z.boolean().default(false),
      },
      annotations: DESTRUCTIVE,
    },
    async (a) =>
      guard(async () => {
        if (!config.allowWrite) throw new Error("Write tools are disabled. Set TALLY_ALLOW_WRITE=1 to enable.");
        const x = a.xml.trim();
        if (!/^<ENVELOPE[\s>]/i.test(x)) throw new Error("XML must start with <ENVELOPE>.");
        if (!/<TALLYREQUEST>\s*Import/i.test(x)) throw new Error("Only Import Data requests are accepted here. Use tally_export_report / tally_run_collection for reads.");
        const deleting = /ACTION\s*=\s*"(Delete)"/i.test(x);
        if (deleting && !config.allowDelete) throw new Error('This request deletes records (ACTION="Delete"). Set TALLY_ALLOW_DELETE=1 to permit deletes.');
        if (!/<SVCURRENTCOMPANY>[^<]+<\/SVCURRENTCOMPANY>/i.test(x) && !config.defaultCompany) {
          throw new Error("The XML must name its company via <SVCURRENTCOMPANY> (writes never fall back to the active company).");
        }
        if (!a.confirm) {
          return ok({
            mode: "DRY RUN - nothing was sent",
            bytes: x.length,
            actions: [...new Set([...x.matchAll(/ACTION\s*=\s*"(\w+)"/gi)].map((m) => m[1]))],
            deletes: deleting,
            next: "Call again with confirm=true to import.",
          });
        }
        return ok(await sendImport(x));
      })
  );
}
