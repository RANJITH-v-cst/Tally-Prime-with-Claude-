/**
 * Minimal fake TallyPrime HTTP-XML gateway for testing without Tally.
 * It mimics: HTTP 200 on errors (<LINEERROR>), illegal &#4; characters, collection/report export shapes,
 * and it records the max number of concurrent requests (Tally is single threaded; the server must queue).
 */
import http from "node:http";

export interface MockState {
  requests: string[];
  maxConcurrent: number;
  imports: string[];
}

const LEDGERS = [
  { name: "Cash", parent: "Cash-in-Hand", opening: -10000, closing: -15000 },
  { name: "ABC Traders", parent: "Sundry Debtors", opening: -5000, closing: -11800 },
  { name: "XYZ Ltd", parent: "Sundry Debtors", opening: 0, closing: -23600 },
  { name: "Sales Account", parent: "Sales Accounts", opening: 0, closing: 30000 },
  { name: "Output IGST", parent: "Duties & Taxes", opening: 0, closing: 5400 },
  { name: "Capital", parent: "Capital Account", opening: 15000, closing: 15000 },
];

const GROUPS = [
  { name: "Capital Account", parent: "&#4; Primary", reserved: "Capital Account" },
  { name: "Current Assets", parent: "&#4; Primary", reserved: "Current Assets" },
  { name: "Current Liabilities", parent: "&#4; Primary", reserved: "Current Liabilities" },
  { name: "Sales Accounts", parent: "&#4; Primary", reserved: "Sales Accounts" },
  { name: "Cash-in-Hand", parent: "Current Assets", reserved: "Cash-in-Hand" },
  { name: "Sundry Debtors", parent: "Current Assets", reserved: "Sundry Debtors" },
  { name: "Duties & Taxes", parent: "Current Liabilities", reserved: "Duties & Taxes" },
];

const STOCK = [
  { name: "Widget", parent: "Products", unit: "Nos", cb: "50 Nos", cv: -25000 },
  { name: "Gadget", parent: "Products", unit: "Nos", cb: "30 Nos", cv: -15000 },
];

interface V {
  date: string;
  type: string;
  no: string;
  party: string;
  narration: string;
  entries: Array<[string, number]>;
  items?: Array<{ item: string; qty: number; rate: number; amount: number; ledger: string }>;
}
const VOUCHERS: V[] = [
  {
    date: "20260410", type: "Sales", no: "1", party: "ABC Traders", narration: "April supply",
    entries: [["ABC Traders", -11800], ["Sales Account", 10000], ["Output IGST", 1800]],
    items: [{ item: "Widget", qty: 10, rate: 1000, amount: 10000, ledger: "Sales Account" }],
  },
  { date: "20260420", type: "Receipt", no: "1", party: "ABC Traders", narration: "Part payment", entries: [["Cash", -5000], ["ABC Traders", 5000]] },
  {
    date: "20260505", type: "Sales", no: "2", party: "XYZ Ltd", narration: "",
    entries: [["XYZ Ltd", -23600], ["Sales Account", 20000], ["Output IGST", 3600]],
    items: [{ item: "Gadget", qty: 20, rate: 1000, amount: 20000, ledger: "Sales Account" }],
  },
];

const m = (re: RegExp, s: string) => re.exec(s)?.[1] ?? "";
const amt = (n: number) => n.toFixed(2);

function collectionXml(body: string): string {
  const type = m(/<COLLECTION[^>]*>\s*<TYPE>([^<]+)<\/TYPE>/, body);
  const childOf = m(/<CHILDOF>([^<]+)<\/CHILDOF>/, body);
  const from = m(/<SVFROMDATE>(\d+)<\/SVFROMDATE>/, body);
  const to = m(/<SVTODATE>(\d+)<\/SVTODATE>/, body);
  let rows = "";
  if (type === "Company") {
    rows = ["Demo Traders", "Second Co"].map((n) => `<COMPANY NAME="${n}"><BOOKSFROM TYPE="Date">20260401</BOOKSFROM><STARTINGFROM TYPE="Date">20260401</STARTINGFROM><GUID>g-${n}</GUID></COMPANY>`).join("");
  } else if (type === "Ledger") {
    rows = LEDGERS.filter((l) => !childOf || l.parent === childOf || (childOf === "Current Assets" && ["Cash-in-Hand", "Sundry Debtors"].includes(l.parent)))
      .map(
        (l) =>
          `<LEDGER NAME="${l.name}" RESERVEDNAME=""><PARENT TYPE="String">${l.parent}</PARENT><OPENINGBALANCE TYPE="Amount">${amt(l.opening)}</OPENINGBALANCE><CLOSINGBALANCE TYPE="Amount">${amt(l.closing)}</CLOSINGBALANCE>` +
          (body.includes("PartyGSTIN")
            ? `<PARTYGSTIN>33ABCDE1234F1Z5</PARTYGSTIN><GSTREGISTRATIONTYPE>Regular</GSTREGISTRATIONTYPE><LEDSTATENAME>Tamil Nadu</LEDSTATENAME><EMAIL>a@b.com</EMAIL><LEDMAILINGDETAILS.LIST><ADDRESS.LIST TYPE="String"><ADDRESS>12 Main Road</ADDRESS><ADDRESS>Coimbatore</ADDRESS></ADDRESS.LIST><PINCODE>641001</PINCODE></LEDMAILINGDETAILS.LIST>`
            : "") +
          (body.includes("IFSCode") ? `<BANKACCHOLDERNAME>Holder</BANKACCHOLDERNAME><BANKDETAILS>1234567890</BANKDETAILS><IFSCODE>HDFC0000001</IFSCODE>` : "") +
          `</LEDGER>`
      )
      .join("");
  } else if (type === "Group") {
    rows = GROUPS.map((g) => `<GROUP NAME="${g.name}" RESERVEDNAME="${g.reserved}"><PARENT TYPE="String">${g.parent}</PARENT></GROUP>`).join("");
  } else if (type === "Stock Item") {
    rows = STOCK.map((s) => `<STOCKITEM NAME="${s.name}"><PARENT TYPE="String">${s.parent}</PARENT><BASEUNITS>${s.unit}</BASEUNITS><CLOSINGBALANCE>${s.cb}</CLOSINGBALANCE><CLOSINGVALUE>${amt(s.cv)}</CLOSINGVALUE></STOCKITEM>`).join("");
  } else if (type === "Voucher") {
    rows = VOUCHERS.filter((v) => (!from || v.date >= from) && (!to || v.date <= to) && (!childOf || v.type === childOf))
      .map((v) => {
        const le = v.entries
          .map(([l, a]) => `<ALLLEDGERENTRIES.LIST><LEDGERNAME>${l}</LEDGERNAME><ISDEEMEDPOSITIVE>${a < 0 ? "Yes" : "No"}</ISDEEMEDPOSITIVE><AMOUNT>${amt(a)}</AMOUNT></ALLLEDGERENTRIES.LIST>`)
          .join("");
        const items = (v.items ?? [])
          .map(
            (i) =>
              `<ALLINVENTORYENTRIES.LIST><STOCKITEMNAME>${i.item}</STOCKITEMNAME><RATE>${amt(i.rate)}/Nos</RATE><AMOUNT>${amt(i.amount)}</AMOUNT><BILLEDQTY> ${i.qty} Nos</BILLEDQTY><ACTUALQTY> ${i.qty} Nos</ACTUALQTY>` +
              `<ACCOUNTINGALLOCATIONS.LIST><LEDGERNAME>${i.ledger}</LEDGERNAME></ACCOUNTINGALLOCATIONS.LIST><BATCHALLOCATIONS.LIST><GODOWNNAME>Main Location</GODOWNNAME></BATCHALLOCATIONS.LIST></ALLINVENTORYENTRIES.LIST>`
          )
          .join("");
        return `<VOUCHER REMOTEID="r${v.no}" VCHTYPE="${v.type}"><DATE>${v.date}</DATE><VOUCHERNUMBER>${v.no}</VOUCHERNUMBER><VOUCHERTYPENAME>${v.type}</VOUCHERTYPENAME><PARTYLEDGERNAME>${v.party}</PARTYLEDGERNAME><NARRATION>${v.narration}</NARRATION><ISCANCELLED>No</ISCANCELLED><ISOPTIONAL>No</ISOPTIONAL><GUID>guid-${v.type}-${v.no}</GUID>${le}${body.includes("AllInventoryEntries") ? items : ""}</VOUCHER>`;
      })
      .join("");
  } else {
    return `<ENVELOPE><LINEERROR>Unknown object type '${type}' in collection</LINEERROR></ENVELOPE>`;
  }
  return `<ENVELOPE><HEADER><VERSION>1</VERSION><STATUS>1</STATUS></HEADER><BODY><DESC></DESC><DATA><COLLECTION>${rows}</COLLECTION></DATA></BODY></ENVELOPE>`;
}

function handle(body: string, state: MockState): string {
  if (body.includes("Import Data")) {
    state.imports.push(body);
    if (body.includes("FAIL-ME")) return `<RESPONSE><CREATED>0</CREATED><ERRORS>1</ERRORS><LINEERROR>Ledger 'FAIL-ME' parent group does not exist</LINEERROR></RESPONSE>`;
    return `<RESPONSE><CREATED>1</CREATED><ALTERED>0</ALTERED><DELETED>0</DELETED><LASTVCHID>77</LASTVCHID><ERRORS>0</ERRORS><EXCEPTIONS>0</EXCEPTIONS></RESPONSE>`;
  }
  const id = m(/<ID>([^<]+)<\/ID>/, body);
  const company = m(/<SVCURRENTCOMPANY>([^<]*)<\/SVCURRENTCOMPANY>/, body);
  if (company === "No Such Co") return `<ENVELOPE><LINEERROR>Could not set 'SVCurrentCompany' to 'No Such Co'</LINEERROR></ENVELOPE>`;
  if (body.includes("<TYPE>Collection</TYPE>")) return collectionXml(body);
  if (id === "Bills Receivable") {
    return `<ENVELOPE><BILLFIXED><BILLDATE>10-Apr-26</BILLDATE><BILLREF>1</BILLREF><BILLPARTY>ABC Traders</BILLPARTY></BILLFIXED><BILLCL>-11800.00</BILLCL><BILLDUE>10-May-26</BILLDUE><BILLOVERDUE>45</BILLOVERDUE>` +
      `<BILLFIXED><BILLDATE>05-May-26</BILLDATE><BILLREF>2</BILLREF><BILLPARTY>XYZ Ltd</BILLPARTY></BILLFIXED><BILLCL>-23600.00</BILLCL><BILLDUE>05-Jun-26</BILLDUE><BILLOVERDUE>0</BILLOVERDUE></ENVELOPE>`;
  }
  if (id === "Balance Sheet") return `<ENVELOPE><BSNAME><DSPACCNAME><DSPDISPNAME>Capital Account</DSPDISPNAME></DSPACCNAME></BSNAME><BSAMT><BSMAINAMT>15000.00</BSMAINAMT></BSAMT></ENVELOPE>`;
  return `<ENVELOPE><LINEERROR>Unknown Request, cannot be processed. Report '${id}' not found</LINEERROR></ENVELOPE>`;
}

export function startMock(port: number): Promise<{ state: MockState; close: () => Promise<void> }> {
  const state: MockState = { requests: [], maxConcurrent: 0, imports: [] };
  let active = 0;
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", async () => {
      active++;
      state.maxConcurrent = Math.max(state.maxConcurrent, active);
      const body = Buffer.concat(chunks).toString("utf8");
      state.requests.push(body);
      await new Promise((r) => setTimeout(r, 25)); // make overlap observable
      const out = handle(body, state);
      active--;
      res.writeHead(200, { "Content-Type": "text/xml" }).end(out);
    });
  });
  return new Promise((resolve) =>
    server.listen(port, "127.0.0.1", () => resolve({ state, close: () => new Promise<void>((r) => server.close(() => r())) }))
  );
}
