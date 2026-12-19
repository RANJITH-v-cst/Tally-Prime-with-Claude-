import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { config } from "../config.js";
import { clearCache } from "../tally/client.js";
import { getVouchers, listCompanies, listLedgers, listMasters, listStockItems } from "../tally/queries.js";
import { READ, WRITE, company, guard, isoDate, limitArg, offsetArg, ok, page } from "./helpers.js";

const MASTER_TYPES = [
  "Group",
  "Ledger",
  "Stock Item",
  "Stock Group",
  "Stock Category",
  "Godown",
  "Unit",
  "Voucher Type",
  "Cost Centre",
  "Cost Category",
  "Currency",
  "Employee",
  "Budget",
  "Price Level",
] as const;

export function registerReadTools(server: McpServer) {
  server.registerTool(
    "tally_status",
    {
      title: "Tally connection status",
      description:
        "Check that TallyPrime's HTTP-XML gateway is reachable and list loaded companies. Also reports whether write mode is enabled. Run this first if anything fails.",
      inputSchema: {},
      annotations: READ,
    },
    async () =>
      guard(async () => {
        const companies = await listCompanies();
        return ok({
          connected: true,
          gateway: `${config.host}:${config.port}`,
          companiesLoaded: companies.length,
          companies: companies.map((c) => c.name),
          defaultCompany: config.defaultCompany || "(active company in Tally)",
          writeEnabled: config.allowWrite,
          deleteEnabled: config.allowDelete,
        });
      })
  );

  server.registerTool(
    "tally_list_companies",
    {
      title: "List companies",
      description: "List the companies loaded in TallyPrime with their books-from dates.",
      inputSchema: {},
      annotations: READ,
    },
    async () => guard(async () => ok(await listCompanies()))
  );

  server.registerTool(
    "tally_list_ledgers",
    {
      title: "List ledgers",
      description:
        "List ledger masters with group, opening and closing balance. Balance sign follows Tally: NEGATIVE = Debit, POSITIVE = Credit. Closing balance is as on 'to' (default: Tally's current period). Optionally filter by group (includes sub-groups) or name substring, and include GST/contact/address or bank details.",
      inputSchema: {
        company,
        group: z.string().optional().describe("Ledger group name, e.g. 'Sundry Debtors' (sub-groups included)"),
        search: z.string().optional().describe("Case-insensitive name substring"),
        from: isoDate("Period start").optional(),
        to: isoDate("As-on / period end").optional(),
        includeContact: z.boolean().default(false).describe("Add GSTIN, state, phone, email, address, pincode"),
        includeBank: z.boolean().default(false).describe("Add bank account holder, account number, IFSC, branch"),
        nonZeroOnly: z.boolean().default(false).describe("Only ledgers with a closing balance"),
        limit: limitArg,
        offset: offsetArg,
      },
      annotations: READ,
    },
    async (a) =>
      guard(async () => {
        let rows = await listLedgers({ company: a.company, group: a.group, search: a.search, from: a.from, to: a.to, contact: a.includeContact, bank: a.includeBank });
        if (a.nonZeroOnly) rows = rows.filter((r) => r.closing !== 0);
        return ok(page(rows, a.limit, a.offset));
      })
  );

  server.registerTool(
    "tally_get_ledger",
    {
      title: "Get one ledger",
      description: "Full details of one ledger by exact name: group, balances, GSTIN, address, contact and bank details.",
      inputSchema: { company, name: z.string().describe("Exact ledger name"), from: isoDate("Period start").optional(), to: isoDate("As-on date").optional() },
      annotations: READ,
    },
    async (a) =>
      guard(async () => {
        const rows = await listLedgers({ company: a.company, from: a.from, to: a.to, contact: true, bank: true, search: a.name });
        const exact = rows.find((r) => String(r.name).toLowerCase() === a.name.toLowerCase());
        if (exact) return ok(exact);
        return ok({ found: false, closestMatches: rows.slice(0, 10).map((r) => r.name) });
      })
  );

  server.registerTool(
    "tally_list_stock_items",
    {
      title: "List stock items",
      description: "List stock items with group, category, unit and opening/closing quantity and value (closing as on 'to'). Optionally include HSN code.",
      inputSchema: {
        company,
        group: z.string().optional(),
        search: z.string().optional(),
        from: isoDate("Period start").optional(),
        to: isoDate("As-on / period end").optional(),
        includeHSN: z.boolean().default(false),
        nonZeroOnly: z.boolean().default(false).describe("Only items with closing stock"),
        limit: limitArg,
        offset: offsetArg,
      },
      annotations: READ,
    },
    async (a) =>
      guard(async () => {
        let rows = await listStockItems({ company: a.company, group: a.group, search: a.search, from: a.from, to: a.to, hsn: a.includeHSN });
        if (a.nonZeroOnly) rows = rows.filter((r) => r.closingValue !== 0 || (r.closingQty && Number.parseFloat(r.closingQty) !== 0));
        return ok(page(rows, a.limit, a.offset));
      })
  );

  server.registerTool(
    "tally_list_masters",
    {
      title: "List any master",
      description:
        "List any master type (groups, stock groups, godowns, units, voucher types, cost centres, currencies, employees...). Pass 'fields' for extra TDL methods to fetch (e.g. Parent, BaseUnits).",
      inputSchema: {
        company,
        type: z.enum(MASTER_TYPES),
        fields: z.array(z.string()).default(["Parent"]).describe("TDL methods to fetch"),
        search: z.string().optional(),
        limit: limitArg,
        offset: offsetArg,
      },
      annotations: READ,
    },
    async (a) => guard(async () => ok(page(await listMasters(a.type, a.fields, a.company, a.search), a.limit, a.offset)))
  );

  server.registerTool(
    "tally_get_vouchers",
    {
      title: "Get vouchers",
      description:
        "Fetch vouchers for a date range. Large ranges are fetched month-by-month automatically (Tally's gateway is single threaded). Filter by voucher type (sub-types included), party, a ledger touched, number, narration text or amount. Set includeItems for inventory lines. Debit entries are negative, credit positive.",
      inputSchema: {
        company,
        from: isoDate("From date"),
        to: isoDate("To date"),
        voucherType: z.string().optional().describe("e.g. Sales, Purchase, Receipt, Payment, Journal, Contra"),
        party: z.string().optional().describe("Party ledger name substring"),
        ledger: z.string().optional().describe("Exact ledger that must appear in the voucher entries"),
        numberContains: z.string().optional(),
        narrationContains: z.string().optional(),
        minAmount: z.number().optional(),
        maxAmount: z.number().optional(),
        includeItems: z.boolean().default(false),
        includeCancelled: z.boolean().default(false),
        limit: limitArg,
        offset: offsetArg,
      },
      annotations: READ,
    },
    async (a) =>
      guard(async () => {
        const res = await getVouchers({ ...a, maxRows: a.offset + a.limit });
        const p = page(res.vouchers, a.limit, a.offset);
        return ok({ ...p, monthsScanned: res.chunks, scanTruncated: res.truncated });
      })
  );

  server.registerTool(
    "tally_get_voucher",
    {
      title: "Get one voucher",
      description: "Find a single voucher by its number (and optionally voucher type / date window) and return it with all ledger and item lines.",
      inputSchema: {
        company,
        voucherNumber: z.string(),
        voucherType: z.string().optional(),
        from: isoDate("Search from").optional().describe("Defaults to the current financial year start"),
        to: isoDate("Search to").optional().describe("Defaults to today"),
      },
      annotations: READ,
    },
    async (a) =>
      guard(async () => {
        const today = new Date().toISOString().slice(0, 10);
        const fyFrom = (() => {
          const d = new Date();
          const y = d.getUTCMonth() >= 3 ? d.getUTCFullYear() : d.getUTCFullYear() - 1;
          return `${y}-04-01`;
        })();
        const res = await getVouchers({
          company: a.company,
          from: a.from ?? fyFrom,
          to: a.to ?? today,
          voucherType: a.voucherType,
          numberContains: a.voucherNumber,
          includeItems: true,
          includeCancelled: true,
        });
        const exact = res.vouchers.filter((v) => v.number.toLowerCase() === a.voucherNumber.toLowerCase());
        return ok(exact.length ? exact : { found: false, similar: res.vouchers.slice(0, 10).map((v) => ({ number: v.number, date: v.date, type: v.type })) });
      })
  );

  server.registerTool(
    "tally_clear_cache",
    {
      title: "Clear cache",
      description: "Drop the short-lived master-data cache so the next call re-reads Tally (use after masters were edited in Tally).",
      inputSchema: {},
      annotations: WRITE,
    },
    async () => guard(async () => (clearCache(), ok("Cache cleared.")))
  );
}
