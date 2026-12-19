# Tally Claude MCP Server

An [MCP](https://modelcontextprotocol.io) server that lets Claude work directly with **TallyPrime** through its HTTP-XML gateway: look up ledgers and stock, pull vouchers, run sales / outstanding / trial-balance analysis, run custom TDL collections, and (optionally, behind safety switches) create ledgers and vouchers.

It is built around the way the Tally gateway really behaves (single-threaded, HTTP 200 on errors, illegal XML characters, slow big date ranges) and ships with a Tally/TDL field reference so Claude uses the right field names.

```
Claude Desktop  <-- MCP (stdio) -->  tally-claude-mcp-server  <-- HTTP-XML :9000 -->  TallyPrime
```

## 1. Enable the gateway in TallyPrime

`F1 (Help) > Settings > Connectivity > Client/Server configuration` and set **TallyPrime acts as = Both** (or Server), **Enable ODBC/XML = Yes**, **Port = 9000**. Keep the company you want to query **open (loaded)**.

## 2. Install and build

```bash
cd tally-claude-mcp-server
npm install
npm run build
npm test          # runs 52 checks against a built-in fake Tally gateway (no Tally needed)
```

Requires Node 18+.

## 3. Connect to Claude Desktop

Add the block from [`claude_desktop_config.example.json`](claude_desktop_config.example.json) to `claude_desktop_config.json` (Claude Desktop > Settings > Developer > Edit Config), fix the path, and restart Claude Desktop. Then ask: *"Check my Tally connection"*.

Optional remote/HTTP mode (for other MCP clients): `MCP_AUTH_TOKEN=<long-random> npm run start:http` serves `POST http://127.0.0.1:3333/mcp` with bearer auth, stateless. It refuses to start without a token and binds to localhost by default. Do not expose Tally's port 9000 itself to a network.

## Configuration (environment variables)

| Variable | Default | Meaning |
|---|---|---|
| `TALLY_HOST` / `TALLY_PORT` | `127.0.0.1` / `9000` | Gateway address |
| `TALLY_COMPANY` | empty | Default company (exact name). Empty = company active in Tally |
| `TALLY_TIMEOUT_MS` / `TALLY_RETRIES` | `90000` / `2` | Per-request timeout; retries for connection/timeout errors only |
| `TALLY_ALLOW_WRITE` | `0` | **Writes are off by default.** `1` enables create/import tools |
| `TALLY_ALLOW_DELETE` | `0` | Needed in addition for `ACTION="Delete"` imports |
| `TALLY_MAX_ROWS` | `2000` | Hard cap on rows per call |
| `TALLY_CACHE_TTL_SECONDS` | `30` | Master-data cache (0 = off) |
| `MCP_HTTP_HOST/PORT`, `MCP_AUTH_TOKEN` | `127.0.0.1` / `3333` / none | HTTP mode only |

## Tools (22)

**Connection / masters**
`tally_status` · `tally_list_companies` · `tally_list_ledgers` (group, search, GST/contact/address, bank details) · `tally_get_ledger` · `tally_list_stock_items` (qty, value, optional HSN) · `tally_list_masters` (groups, godowns, units, voucher types, cost centres...) · `tally_clear_cache`

**Vouchers**
`tally_get_vouchers` (type, party, ledger, number, narration, amount filters; item lines optional) · `tally_get_voucher` · `tally_daybook`

**Reports / analysis**
`tally_ledger_statement` (running balance, **self-checks against Tally's closing balance**) · `tally_sales_report` (item-wise and invoice-wise layouts, FAMILY = party ledger's group) · `tally_sales_analytics` (by month / party / family / item / item group / voucher type) · `tally_trial_balance` (primary group / group / ledger; reports whether Dr = Cr) · `tally_outstandings` (bill-wise receivables/payables with ageing)

**Power tools**
`tally_run_collection` (any TDL collection: fetch, compute, filter, child-of; read-only) · `tally_export_report` (any native or custom TDL report by name) · `tally_reference` (confirmed fields / syntax / gotchas)

**Guarded writes** (need `TALLY_ALLOW_WRITE=1`)
`tally_create_ledger` (GST registration, mailing address, contacts, bill-wise) · `tally_create_stock_item` (GST rate split into CGST/SGST/IGST, HSN, opening stock, batch/godown) · `tally_create_voucher` (Receipt / Payment / Journal / Contra / item invoices) · `tally_import_xml` (raw Import Data)

The field names for the create tools were taken from TallyPrime master exports (`accounting.json` / `inventory.json`): `LEDGSTREGDETAILS.LIST`, `LEDMAILINGDETAILS.LIST`, `CONTACTDETAILS.LIST`, `GSTDETAILS.LIST`, `HSNDETAILS.LIST`, `BATCHALLOCATIONS.LIST`, etc. The parent group, stock group, category, unit and godown must already exist in Tally.

Also exposed: resources `tally://reference/*` and `tally://server/settings`, and prompts `daybook_review`, `receivables_followup`, `sales_review`, `ledger_reconcile`, `tdl_helper`.

## Conventions you should know

- **Sign convention:** Tally uses **negative = Debit, positive = Credit** for balances and voucher ledger entries. Every tool follows it and says so in its output.
- **Dates:** `YYYY-MM-DD` in, ISO out. Tally receives `YYYYMMDD`.
- **Large ranges** are split into calendar months automatically and merged; calls to Tally are serialised through one queue because the gateway is single threaded.
- **Tally errors** arrive as HTTP 200 with `<LINEERROR>` / `STATUS 0`; the server turns them into real tool errors with hints.
- Illegal XML characters (`&#4;` etc.) are stripped and UTF-16 responses are decoded.

## Write safety model

1. Off unless `TALLY_ALLOW_WRITE=1`.
2. The company must be named explicitly. Writes never fall back to "the active company".
3. Every write tool previews the exact XML first; it is only sent with `confirm=true`.
4. Vouchers must balance (Dr = Cr) or are rejected before reaching Tally.
5. Deletes need a second switch (`TALLY_ALLOW_DELETE=1`). Back up the company before bulk imports.

## Example requests to Claude

- "List all Sundry Debtors with closing balance above zero and their GSTIN."
- "Sales by party for April to June 2026, top 15, with share of total."
- "Show the ledger statement for *Cash* for this month and confirm it reconciles."
- "Receivables ageing as on today. Draft reminder messages for the top 5 overdue parties."
- "Run a collection of Stock Items where closing balance is negative."
- "Write a TDL to add a Contact No. field to the Ledger master. Check field names first."
- "Create a ledger named 'ABC Traders' under Sundry Debtors with GSTIN 33AAAAA0000A1Z5, Tamil Nadu as state, and bill-wise tracking on. Show me the XML first."
- "Create a stock item 'Widget X' under Products, unit Nos, 18% GST, HSN 85044030, opening 10 Nos worth 1000 in Main Location. Preview it first."

## Validation status (please read)

The 52 automated checks run against a **mock** gateway that reproduces Tally's XML shapes and quirks. They prove the server logic, filtering, chunking, queueing, error handling and write guards. They do **not** prove every TDL method name against your TallyPrime release. The following depend on live Tally behaviour and are the first things to verify on your system (each returns a clear Tally error if a name is wrong, and `tally_run_collection` lets you test alternatives quickly):

- stock `ClosingRate` and the optional HSN compute (`$$GetInfoFromHierarchy`)
- `Bills Receivable` / `Bills Payable` report tags (`BILLFIXED`, `BILLCL`, `BILLDUE`, `BILLOVERDUE`)
- item-invoice voucher XML in `tally_create_voucher` (GST ledgers, batch/godown requirements vary by company configuration)
- GST/HSN/batch XML in `tally_create_stock_item` and GST/mailing XML in `tally_create_ledger` (field names come from exports, but Tally may require company-specific defaults). Preview first and test on a copy company.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `ECONNREFUSED` | TallyPrime not running, or gateway not enabled / wrong port (see step 1) |
| Timeout | Tally is busy or showing a dialog; narrow the date range |
| "Could not set SVCurrentCompany" | Name must match exactly and the company must be open; use `tally_list_companies` |
| Works after restart, fails the next day | Company/gateway went idle: re-open the company in Tally; the server retries transport errors with backoff but cannot reload a closed company |
| Empty results for a ledger group | Use the group's exact name (it may have been renamed); `tally_list_masters type=Group` |

## Layout

```
src/index.ts          stdio + HTTP entry
src/server.ts         tool/resource/prompt registration
src/tally/client.ts   queue, retries, decoding, error detection, cache
src/tally/xml.ts      envelopes, escaping, date/month helpers, parsing
src/tally/queries.ts  masters, vouchers, group roll-up, bills
src/tools/*.ts        read, reports, advanced, write tools
src/reference.ts      Tally/TDL field & syntax knowledge base
test/                 mock Tally gateway + MCP smoke tests
```

# Tally-Prime-with-Claude-
