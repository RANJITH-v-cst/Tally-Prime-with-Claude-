/**
 * Tally / TDL knowledge base exposed to Claude (MCP resources + tally_reference tool).
 * Everything here is confirmed working knowledge from real TallyPrime customisation work (Developer Mode, Ctrl+Alt+B,
 * official TallyHelp / TDL reference). Keep entries short and exact: they are meant to stop wrong field names.
 */

export interface RefEntry {
  topic: string;
  keywords: string[];
  body: string;
}

export const REFERENCE: RefEntry[] = [
  {
    topic: "symbols",
    keywords: ["symbol", "$", "$$", "##", "@@", "#", "prefix", "formula", "variable"],
    body: `TDL symbol prefixes
- $   value of a method/field/UDF on the object in context (e.g. $Name, $Parent)
- $$  built-in function call (e.g. $$MachineDate, $$IsFileExists)
- ##  value of a system/global variable (e.g. ##SVCurrentCompany)
- @   local formula; @@ global/system formula (must be defined in [System: Formula])
- #   field reference, or the prefix that alters an existing definition ([#Form: X])
- Multi-word Field/Definition names are space-literal: "#VCHBILL Date11" must keep the space everywhere.
- A Compute method defined with a space ("Owner Company") is referenced WITHOUT the space and with a single $ ($OwnerCompany).
- All [Part]/[Line]/[Field] definitions are flat at root level (no nesting). Use "!" to modify an existing definition.
- [System: Formula] has no inherent object context.
- "Local: Field: ... Set as: \\"\\"" silently blanks UDF values.`,
  },
  {
    topic: "collection-functions",
    keywords: ["collectionfield", "filtercount", "filtervalue", "collectionfieldbykey", "collection function"],
    body: `Collection functions
- $$CollectionField:<ValueExpr>:<Position>:<CollectionName>
- $$CollectionFieldByKey:<ValueExpr>:<CollectionName>:<Position>:<KeyFormula>   (working real-world form; same shape as $$FilterValue)
- $$FilterCount / $$CollectionField / $$CollectionFieldByKey do NOT work at Menu level - Report/Collection context only.
- Loop collection: Collection: <Name> : Collection: <Data Collection>[:<Loop Collection Name>[:<Condition>]]
- Dotted-path access: $(<ObjectType>,<Identifier>).<SubCollection>[<Index>,<Condition>].MethodName ; relative context . / .. / ...
- Switch stops at the first matching condition (faster); Option evaluates all - prefer Switch for mutually exclusive branches.
- $$GroupSundryDebtors / $$GroupSundryCreditors return the real (possibly renamed) group name - safer than literals.`,
  },
  {
    topic: "ledger-fields",
    keywords: ["ledger", "bank", "ifsc", "gstin", "party", "address", "contact"],
    body: `Ledger master fields (confirmed)
- Bank: $BankAccHolderName, $BankDetails (account number), $IFSCode, $PaymentDetails.BankBranchName ; fetch Child Of: $$SysName:BankAccounts for bank ledgers
- Company GSTIN: $GSTRegistrationNumber:Company:##SVCurrentCompany
- Party GSTIN on ledger: $PartyGSTIN ; type $GSTRegistrationType ; state $LedStateName
- Mailing address in XML is nested: LEDMAILINGDETAILS.LIST > ADDRESS.LIST / PINCODE (fetch LedMailingDetails.Address, LedMailingDetails.PinCode)
- Party "family" in reports = $Parent of the party ledger (the Ledger Group name).
- Sign convention in XML/collections: DEBIT amounts are NEGATIVE, CREDIT amounts POSITIVE (ledger balances and voucher ledger entries).`,
  },
  {
    topic: "voucher-structure",
    keywords: ["voucher", "invoice", "inventory", "accounting", "entries", "sales"],
    body: `Voucher XML structure
- Ledger lines: ALLLEDGERENTRIES.LIST (LEDGERNAME, ISDEEMEDPOSITIVE, AMOUNT). Debit: ISDEEMEDPOSITIVE=Yes, AMOUNT negative. Credit: No, positive.
- Item lines: ALLINVENTORYENTRIES.LIST (STOCKITEMNAME, RATE "100.00/Nos", AMOUNT, BILLEDQTY, ACTUALQTY, ACCOUNTINGALLOCATIONS.LIST for the sales/purchase ledger, BATCHALLOCATIONS.LIST for godown).
- Accounting-invoice mode uses "EI AccInfo" rows (NOT "EI InvInfo"); header titles come from "Before: VCH AmtTitle" in "EI ColumnOne"; value fields use "Right Fields: Before: EI Value".
- Use Local overrides scoped inside [#Form: Sales Color]-style forms to stop UDF columns bleeding into every voucher form.
- Voucher period export uses SVFROMDATE / SVTODATE (YYYYMMDD). Company is chosen with SVCURRENTCOMPANY.`,
  },
  {
    topic: "gateway",
    keywords: ["gateway", "http", "xml", "port", "9000", "timeout", "error", "connection", "disconnect"],
    body: `HTTP-XML gateway rules (port 9000)
- The gateway is SINGLE THREADED: one request at a time. This server queues every call.
- It answers HTTP 200 even on failure: look for <LINEERROR> or <STATUS>0</STATUS> / IMPORTRESULT with ERRORS>0.
- Always send STATICVARIABLES: SVEXPORTFORMAT=$$SysName:XML, SVCURRENTCOMPANY, SVFROMDATE, SVTODATE. Dates as YYYYMMDD.
- Large date ranges time out: fetch month by month and merge (this server does it automatically).
- If Tally was idle for a day the gateway/company can look "disconnected": retry with backoff; a company still has to be OPEN (loaded) in Tally.
- Strip illegal XML characters (&#4; etc.) before parsing. Responses may be UTF-16LE.
- Active company tag in ODBC/XML requests: BASICCOMPANYNAME / CURRENTCOMPANY ; "List of Companies" is the report for listing loaded companies.`,
  },
  {
    topic: "binary-storage",
    keywords: ["tranmgr", "vchstatus", "binary", "database", "files"],
    body: `TallyPrime data files
- TranMgr.1800 is the primary voucher store; VchStatus.1800 tracks voucher status. Never read/write these directly - use the gateway.`,
  },
  {
    topic: "dates",
    keywords: ["date", "machinedate", "prevday", "arithmetic"],
    body: `Date arithmetic in TDL
- Date supports only + and - with a Number (days): yesterday = $$MachineDate - 1, two days back = $$MachineDate - 2.
- $$PrevDay is NOT valid in TallyPrime.
- Indian financial year runs 1-Apr to 31-Mar.`,
  },
  {
    topic: "hsn",
    keywords: ["hsn", "gst", "gstanalysis", "qty", "hierarchy"],
    body: `HSN / GST
- HSN through item -> group -> company hierarchy using the voucher date (confirmed working in a Sales Register collection Compute):
  Compute : PQRHSNCode : $$GetInfoFromHierarchy:$StockItemName:"Stock Item":"HSNCode":$Date:"GST"
- GST Analysis Qty column pattern: GSTAnalysisPrintSummary with qtyInventoryentries (sample from Tally developer support).`,
  },
  {
    topic: "events-timers",
    keywords: ["timer", "event", "schedule", "refresh", "action"],
    body: `Events, timers, actions
- [System: Event] <Name> : TIMER : <Condition> : <Action> : <Params> ; START TIMER : <Name> : <Seconds> (seconds, not ms); STOP TIMER : <Name>
- Schedule X : Load Company : TRUE : START TIMER : <Name> : <Seconds> starts a timer on company load.
- Documented refresh action is "Refresh Data" (refreshes the active report). "Refresh : <ReportName>" is undocumented - test before relying on it.
- Do If : <Condition> : <Action> [:<Params>] (Release 6+) replaces Option/Switch based conditional Button ActionEx patterns.
- Never trigger EXPORT REPORT from On: Form Accept while the form is still rendering: causes recursive re-entry ("Vertical Page Breaks too big"). Sanitise "/" out of file names built from $$MachineDate / $VoucherNumber and reset session variables after EXPORT REPORT.`,
  },
  {
    topic: "sysinfo",
    keywords: ["sysinfo", "system", "windows", "ip", "machine"],
    body: `$$SysInfo:<Parameter> - ApplicationPath, CurrentPath, SystemDate, SystemTime, SystemTimeHMS, SystemName, IsWindows, WindowsVersion, WindowsUser, IPAddress, MACAddress.`,
  },
  {
    topic: "reports-columns",
    keywords: ["sales report", "item wise", "invoice wise", "columns", "family", "report"],
    body: `Standard custom sales report layouts used with this server
- item_wise: VOUCHER DATE, VOUCHER NUMBER, ITEM NAME, ITEM GROUP, AMOUNT, DISCOUNT, RATE, QTY
- invoice_wise: INV NUMBER, DATE, PARTY NAME, FAMILY, QTY, VALUE   (FAMILY = $Parent of the party ledger)
- Request variables: SVCURRENTCOMPANY, SVFROMDATE, SVTODATE.`,
  },
  {
    topic: "udf",
    keywords: ["udf", "created by", "createdusername", "created time", "custom field"],
    body: `UDF conventions
- Voucher audit UDFs used in Day Book exports: createdusername (index 3001), createdusertime (index 3002).
- UDF indexes must be unique per object type; mixing types on the same name causes type-conflict errors. Declare with [System: UDF].
- To read a UDF in a collection: add it to Fetch (it appears as UDF:<NAME>.LIST in XML) or reference as $<UDFName> in Compute.`,
  },
  {
    topic: "multilingual",
    keywords: ["tamil", "unicode", "multilingual", "language"],
    body: `Tamil / multilingual fixed text: write the TDL in TallyPrime Developer, insert the text, save as text, reopen in Notepad, add the multilingual text with a Windows Unicode font, save with Unicode encoding, then configure the .txt/.tdl in TallyPrime. Dynamic data (ledger / item names) prints in the user's selected language regardless.`,
  },
  {
    topic: "digital-signature",
    keywords: ["signature", "dsc", "stamp", "image"],
    body: `Pure TDL cannot do PKI/DSC signing. It can render a scanned signature/stamp image (Type: Bitmap), conditionally shown with $$IsFileExists, and the path can be set on a Gateway of Tally config screen via a System: Variable.`,
  },
  {
    topic: "performance",
    keywords: ["performance", "optimize", "speed", "keep source", "batch", "slow"],
    body: `TDL performance
- Prefer Switch over Option for exclusive branches; avoid repeated fetches inside loops; use dotted-path access; use summary collections; use Keep Source / Search Key; batch-post imports.
- For external fetchers: sequential monthly chunking plus a local cache beats one huge date-range request.`,
  },
];

export function searchReference(query: string): RefEntry[] {
  const q = query.toLowerCase().trim();
  if (!q || q === "all" || q === "index") return REFERENCE;
  const terms = q.split(/\s+/).filter(Boolean);
  const scored = REFERENCE.map((e) => {
    const hay = `${e.topic} ${e.keywords.join(" ")} ${e.body}`.toLowerCase();
    const score = terms.reduce((s, t) => s + (e.topic.includes(t) ? 5 : 0) + (e.keywords.some((k) => k.includes(t)) ? 3 : 0) + (hay.includes(t) ? 1 : 0), 0);
    return { e, score };
  });
  return scored.filter((x) => x.score > 0).sort((a, b) => b.score - a.score).map((x) => x.e);
}

export function referenceMarkdown(): string {
  return REFERENCE.map((e) => `## ${e.topic}\n${e.body}`).join("\n\n");
}
