import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { config } from "./config.js";
import { REFERENCE, referenceMarkdown } from "./reference.js";

export function registerResources(server: McpServer) {
  server.registerResource(
    "tally-reference",
    "tally://reference/all",
    { title: "Tally / TDL reference", description: "Confirmed field names, XML structures, TDL symbols and gateway rules.", mimeType: "text/markdown" },
    async (uri) => ({ contents: [{ uri: uri.href, mimeType: "text/markdown", text: referenceMarkdown() }] })
  );

  server.registerResource(
    "tally-reference-topic",
    new ResourceTemplate("tally://reference/{topic}", {
      list: async () => ({ resources: REFERENCE.map((r) => ({ uri: `tally://reference/${r.topic}`, name: `reference: ${r.topic}`, mimeType: "text/markdown" })) }),
    }),
    { title: "Tally reference topic", description: "One reference topic.", mimeType: "text/markdown" },
    async (uri, { topic }) => {
      const t = String(topic);
      const e = REFERENCE.find((r) => r.topic === t);
      return { contents: [{ uri: uri.href, mimeType: "text/markdown", text: e ? `## ${e.topic}\n${e.body}` : `Unknown topic "${t}". Topics: ${REFERENCE.map((r) => r.topic).join(", ")}` }] };
    }
  );

  server.registerResource(
    "server-settings",
    "tally://server/settings",
    { title: "Server settings", description: "Effective (non-secret) settings of this MCP server.", mimeType: "application/json" },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "application/json",
          text: JSON.stringify(
            { gateway: `${config.host}:${config.port}`, defaultCompany: config.defaultCompany || null, writeEnabled: config.allowWrite, deleteEnabled: config.allowDelete, maxRows: config.maxRows, timeoutMs: config.timeoutMs },
            null,
            2
          ),
        },
      ],
    })
  );
}

export function registerPrompts(server: McpServer) {
  const user = (text: string) => ({ messages: [{ role: "user" as const, content: { type: "text" as const, text } }] });

  server.registerPrompt(
    "daybook_review",
    {
      title: "Review the day book",
      description: "Review vouchers of a day or range for anomalies.",
      argsSchema: { from: z.string().describe("YYYY-MM-DD"), to: z.string().optional(), company: z.string().optional() },
    },
    ({ from, to, company }) =>
      user(
        `Use tally_daybook${company ? ` for company "${company}"` : ""} from ${from} to ${to ?? from} with includeEntries=true. Review the vouchers: flag cancelled vouchers, unusually large or round amounts, missing narrations, vouchers without a party, suspicious ledger combinations (e.g. personal expenses in business ledgers) and any gaps in voucher numbering. Give a short summary table by voucher type, then a numbered list of items needing attention.`
      )
  );

  server.registerPrompt(
    "receivables_followup",
    {
      title: "Receivables follow-up list",
      description: "Prioritised collection list from outstanding bills.",
      argsSchema: { asOn: z.string().optional().describe("YYYY-MM-DD"), company: z.string().optional() },
    },
    ({ asOn, company }) =>
      user(
        `Use tally_outstandings with kind="receivable"${asOn ? `, asOn="${asOn}"` : ""}${company ? `, company="${company}"` : ""}, view="summary". Rank parties by overdue amount (31+ days weighted highest). For the top 10, pull their bills with view="bills" and party filter, then draft a short, polite payment-reminder message for each that lists invoice numbers, dates and pending amounts.`
      )
  );

  server.registerPrompt(
    "sales_review",
    {
      title: "Sales performance review",
      description: "Monthly trend, top customers and top item groups.",
      argsSchema: { from: z.string().describe("YYYY-MM-DD"), to: z.string().describe("YYYY-MM-DD"), company: z.string().optional() },
    },
    ({ from, to, company }) =>
      user(
        `For ${from} to ${to}${company ? ` in company "${company}"` : ""}, run tally_sales_analytics three times (groupBy month, party, item_group). Summarise: monthly trend with growth %, top 10 customers with share of sales and concentration risk, top item groups. End with 3 concrete observations.`
      )
  );

  server.registerPrompt(
    "ledger_reconcile",
    {
      title: "Reconcile a ledger",
      description: "Statement for a ledger with checks for oddities.",
      argsSchema: { ledger: z.string(), from: z.string(), to: z.string(), company: z.string().optional() },
    },
    ({ ledger, from, to, company }) =>
      user(
        `Use tally_ledger_statement for ledger "${ledger}" from ${from} to ${to}${company ? ` in "${company}"` : ""}. Confirm that it reconciles with Tally's closing balance, then list duplicate amounts, round-sum entries, entries without narration and large movements. Present a clean summary.`
      )
  );

  server.registerPrompt(
    "tdl_helper",
    {
      title: "Write TDL with correct field names",
      description: "Look up confirmed field names first, then write the TDL.",
      argsSchema: { requirement: z.string().describe("What the TDL should do") },
    },
    ({ requirement }) =>
      user(
        `Requirement: ${requirement}\n\nFirst call tally_reference for the relevant topics (symbols, ledger-fields, voucher-structure, collection-functions). If object or method names are still uncertain, verify them with a small tally_run_collection against the live company. Then write the complete corrected TDL inline (not as a file), using flat root-level definitions, "!" for modifications, and space-literal field names. List any assumptions that need Developer Mode (Ctrl+Alt+B) verification.`
      )
  );
}
