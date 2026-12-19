import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { postXml } from "../tally/client.js";
import { runCollection, vars } from "../tally/queries.js";
import { flatten, monthChunks, parseXml, reportRequest, toTallyDate } from "../tally/xml.js";
import { REFERENCE, searchReference } from "../reference.js";
import { READ, company, guard, isoDate, limitArg, offsetArg, ok, page } from "./helpers.js";

export function registerAdvancedTools(server: McpServer) {
  server.registerTool(
    "tally_run_collection",
    {
      title: "Run a custom TDL collection (read-only)",
      description:
        "Escape hatch for anything the other tools don't cover. Builds an inline TDL Collection on any object type and returns the rows as JSON. Read-only (it is an Export request). Use tally_reference first to get exact method/field names. Example: type='Ledger', fetch=['Parent','ClosingBalance'], compute={'IsDebtor':'$$IsSundryDebtor'}, filter='$Parent = \"Sundry Debtors\"'. Set splitByMonth for Voucher collections over long periods.",
      inputSchema: {
        company,
        type: z.string().describe("TDL object type: Ledger, Group, Voucher, Stock Item, Godown, Company, Voucher Type, Cost Centre, ..."),
        fetch: z.array(z.string()).default([]).describe("Methods to Fetch, dotted for sub-objects e.g. 'AllLedgerEntries.LedgerName'"),
        nativeMethods: z.array(z.string()).default([]),
        compute: z.record(z.string(), z.string()).default({}).describe("Computed fields: { FieldName: 'TDL expression' }"),
        filter: z.string().optional().describe("TDL boolean expression evaluated per object"),
        childOf: z.string().optional().describe("Restrict to a group / voucher type (sub-items included)"),
        from: isoDate("SVFROMDATE").optional(),
        to: isoDate("SVTODATE").optional(),
        splitByMonth: z.boolean().default(false).describe("Run once per calendar month between from and to and merge (use for Voucher)"),
        limit: limitArg,
        offset: offsetArg,
      },
      annotations: READ,
    },
    async (a) =>
      guard(async () => {
        const base = { name: "TallyMcpCustom", type: a.type, fetch: a.fetch, nativeMethods: a.nativeMethods, compute: a.compute, filter: a.filter, childOf: a.childOf, belongsTo: true };
        let rows;
        if (a.splitByMonth) {
          if (!a.from || !a.to) throw new Error("splitByMonth needs both from and to.");
          rows = [];
          for (const c of monthChunks(toTallyDate(a.from), toTallyDate(a.to))) rows.push(...(await runCollection(base, vars(a.company, c.from, c.to))));
        } else {
          rows = await runCollection(base, vars(a.company, a.from, a.to));
        }
        return ok(page(rows, a.limit, a.offset));
      })
  );

  server.registerTool(
    "tally_export_report",
    {
      title: "Export any native Tally report",
      description:
        "Run any built-in or TDL-defined report by its exact name (e.g. 'Balance Sheet', 'Profit and Loss', 'Cash Flow', 'Stock Summary', 'GSTR3B', 'Ledger Vouchers', or a custom report added by your TDL) and return the parsed XML. Extra Tally static variables (SVFROMDATE etc. are set from from/to) go in 'variables', e.g. { LEDGERNAME: 'Cash', ExplodeFlag: 'Yes' }. Read-only. Native report XML is verbose; prefer the structured tools when one exists.",
      inputSchema: {
        company,
        report: z.string().describe("Exact report name"),
        from: isoDate("SVFROMDATE").optional(),
        to: isoDate("SVTODATE").optional(),
        variables: z.record(z.string(), z.string()).default({}),
        raw: z.boolean().default(false).describe("Return the XML text unparsed"),
      },
      annotations: READ,
    },
    async (a) =>
      guard(async () => {
        const xml = await postXml(reportRequest(a.report, vars(a.company, a.from, a.to, a.variables)));
        if (a.raw) return ok(xml);
        return ok(flatten(parseXml(xml)?.ENVELOPE ?? {}));
      })
  );

  server.registerTool(
    "tally_reference",
    {
      title: "Tally / TDL field & syntax reference",
      description:
        "Look up confirmed TallyPrime field names, XML structures, TDL symbols, gateway rules and gotchas (bank fields, GSTIN, voucher XML, sign convention, date arithmetic, HSN, timers...). Pass a keyword, or 'all' for the full index. Use before writing TDL or custom collections so field names are right.",
      inputSchema: { query: z.string().default("all").describe("Keyword(s) e.g. 'bank ifsc', 'voucher xml', 'timer', 'date'") },
      annotations: READ,
    },
    async (a) =>
      guard(async () => {
        const hits = searchReference(a.query);
        if (!hits.length) return ok({ found: false, topics: REFERENCE.map((r) => r.topic) });
        return ok(hits.map((h) => `## ${h.topic}\n${h.body}`).join("\n\n"));
      })
  );
}
