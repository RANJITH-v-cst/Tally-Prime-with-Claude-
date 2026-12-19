import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { getBills, getVouchers, groupResolver, ledgerParentMap, listLedgers, stockParentMap } from "../tally/queries.js";
import { READ, company, guard, isoDate, limitArg, offsetArg, ok, page, parseQty, round2 } from "./helpers.js";

function bucket(days: number): string {
  if (days <= 0) return "notDue";
  if (days <= 30) return "1-30";
  if (days <= 60) return "31-60";
  if (days <= 90) return "61-90";
  return "90+";
}

function sortDesc<T>(rows: T[], key: (r: T) => number): T[] {
  return [...rows].sort((a, b) => key(b) - key(a));
}

export function registerReportTools(server: McpServer) {
  /* ---------- ledger statement ---------- */
  server.registerTool(
    "tally_ledger_statement",
    {
      title: "Ledger statement",
      description:
        "Ledger account (like Ledger Vouchers report): opening balance, every voucher touching the ledger with debit/credit and running balance, closing balance. Also cross-checks opening + movement against Tally's own closing balance and reports whether they reconcile.",
      inputSchema: {
        company,
        ledger: z.string().describe("Exact ledger name"),
        from: isoDate("From"),
        to: isoDate("To"),
        limit: limitArg,
        offset: offsetArg,
      },
      annotations: READ,
    },
    async (a) =>
      guard(async () => {
        const masters = await listLedgers({ company: a.company, from: a.from, to: a.to, search: a.ledger });
        const m = masters.find((l) => String(l.name).toLowerCase() === a.ledger.toLowerCase());
        if (!m) return ok({ found: false, closestMatches: masters.slice(0, 10).map((l) => l.name) });
        const res = await getVouchers({ company: a.company, from: a.from, to: a.to, ledger: m.name as string, maxRows: 20000 });
        let running = m.opening as number;
        const rows = res.vouchers.map((v) => {
          const mine = v.ledgerEntries.filter((e) => e.ledger.toLowerCase() === (m.name as string).toLowerCase());
          const amt = mine.reduce((s, e) => s + e.amount, 0);
          running += amt;
          return {
            date: v.date,
            voucherType: v.type,
            number: v.number,
            against: [...new Set(v.ledgerEntries.filter((e) => !mine.includes(e)).map((e) => e.ledger))].join(", "),
            debit: amt < 0 ? round2(-amt) : 0,
            credit: amt > 0 ? round2(amt) : 0,
            balance: round2(running),
            narration: v.narration,
          };
        });
        const totalDr = round2(rows.reduce((s, r) => s + r.debit, 0));
        const totalCr = round2(rows.reduce((s, r) => s + r.credit, 0));
        const computedClosing = round2((m.opening as number) + totalCr - totalDr);
        const tallyClosing = round2(m.closing as number);
        const p = page(rows, a.limit, a.offset);
        return ok({
          ledger: m.name,
          group: m.group,
          balanceSign: "negative = Dr, positive = Cr",
          opening: round2(m.opening as number),
          totalDebit: totalDr,
          totalCredit: totalCr,
          closingComputed: computedClosing,
          closingFromTally: tallyClosing,
          reconciles: Math.abs(computedClosing - tallyClosing) < 0.02,
          ...p,
        });
      })
  );

  /* ---------- sales report (two standard layouts) ---------- */
  server.registerTool(
    "tally_sales_report",
    {
      title: "Sales report",
      description:
        "Sales vouchers in two layouts. item_wise: VOUCHER DATE, VOUCHER NUMBER, ITEM NAME, ITEM GROUP, AMOUNT, DISCOUNT, RATE, QTY. invoice_wise: INV NUMBER, DATE, PARTY NAME, FAMILY (party ledger's group), QTY, VALUE. Works for Purchase too via voucherType.",
      inputSchema: {
        company,
        from: isoDate("From"),
        to: isoDate("To"),
        layout: z.enum(["item_wise", "invoice_wise"]).default("invoice_wise"),
        voucherType: z.string().default("Sales"),
        party: z.string().optional(),
        item: z.string().optional().describe("Item name substring (item_wise only)"),
        limit: limitArg,
        offset: offsetArg,
      },
      annotations: READ,
    },
    async (a) =>
      guard(async () => {
        const res = await getVouchers({ company: a.company, from: a.from, to: a.to, voucherType: a.voucherType, party: a.party, includeItems: true, maxRows: 50000 });
        const [ledgerParent, stockParent] = await Promise.all([ledgerParentMap(a.company), stockParentMap(a.company)]);
        if (a.layout === "invoice_wise") {
          const rows = res.vouchers.map((v) => ({
            invNumber: v.number,
            date: v.date,
            partyName: v.party,
            family: ledgerParent.get(v.party) ?? "",
            qty: round2(v.items.reduce((s, i) => s + parseQty(i.qty), 0)),
            value: round2(v.amount),
          }));
          const p = page(rows, a.limit, a.offset);
          return ok({ layout: "invoice_wise", totalValue: round2(rows.reduce((s, r) => s + r.value, 0)), totalQty: round2(rows.reduce((s, r) => s + r.qty, 0)), ...p });
        }
        let rows = res.vouchers.flatMap((v) =>
          v.items.map((i) => ({
            voucherDate: v.date,
            voucherNumber: v.number,
            party: v.party,
            itemName: i.item,
            itemGroup: stockParent.get(i.item) ?? "",
            amount: round2(Math.abs(i.amount)),
            discount: i.discount,
            rate: i.rate,
            qty: i.qty,
          }))
        );
        if (a.item) rows = rows.filter((r) => r.itemName.toLowerCase().includes(a.item!.toLowerCase()));
        const p = page(rows, a.limit, a.offset);
        return ok({ layout: "item_wise", totalAmount: round2(rows.reduce((s, r) => s + r.amount, 0)), ...p });
      })
  );

  /* ---------- sales analytics ---------- */
  server.registerTool(
    "tally_sales_analytics",
    {
      title: "Sales / purchase analytics",
      description:
        "Aggregate vouchers of a type (default Sales) by month, party, family (party's ledger group), item, item_group or voucher. Returns totals, counts and share-of-total sorted by value. Use for 'top customers', 'monthly trend', 'which item group sells most'.",
      inputSchema: {
        company,
        from: isoDate("From"),
        to: isoDate("To"),
        groupBy: z.enum(["month", "party", "family", "item", "item_group", "voucher_type"]).default("party"),
        voucherType: z.string().default("Sales"),
        top: z.number().int().min(1).max(500).default(25),
      },
      annotations: READ,
    },
    async (a) =>
      guard(async () => {
        const needItems = a.groupBy === "item" || a.groupBy === "item_group";
        const res = await getVouchers({ company: a.company, from: a.from, to: a.to, voucherType: a.voucherType, includeItems: needItems, maxRows: 100000 });
        const [ledgerParent, stockParent] = await Promise.all([
          a.groupBy === "family" ? ledgerParentMap(a.company) : Promise.resolve(new Map<string, string>()),
          a.groupBy === "item_group" ? stockParentMap(a.company) : Promise.resolve(new Map<string, string>()),
        ]);
        const agg = new Map<string, { value: number; count: number; qty: number }>();
        const add = (k: string, value: number, qty = 0) => {
          const cur = agg.get(k) ?? { value: 0, count: 0, qty: 0 };
          cur.value += value;
          cur.count += 1;
          cur.qty += qty;
          agg.set(k, cur);
        };
        for (const v of res.vouchers) {
          switch (a.groupBy) {
            case "month":
              add(v.date.slice(0, 7), v.amount);
              break;
            case "party":
              add(v.party || "(no party)", v.amount);
              break;
            case "family":
              add(ledgerParent.get(v.party) || "(no group)", v.amount);
              break;
            case "voucher_type":
              add(v.type, v.amount);
              break;
            case "item":
              for (const i of v.items) add(i.item, Math.abs(i.amount), parseQty(i.qty));
              break;
            case "item_group":
              for (const i of v.items) add(stockParent.get(i.item) || "(no group)", Math.abs(i.amount), parseQty(i.qty));
              break;
          }
        }
        const total = [...agg.values()].reduce((s, r) => s + r.value, 0);
        let rows = [...agg.entries()].map(([key, r]) => ({ key, value: round2(r.value), entries: r.count, qty: round2(r.qty), sharePct: total ? round2((r.value / total) * 100) : 0 }));
        rows = a.groupBy === "month" ? rows.sort((x, y) => x.key.localeCompare(y.key)) : sortDesc(rows, (r) => r.value);
        return ok({ groupBy: a.groupBy, voucherType: a.voucherType, vouchers: res.vouchers.length, total: round2(total), rows: rows.slice(0, a.top), moreRows: Math.max(0, rows.length - a.top) });
      })
  );

  /* ---------- trial balance ---------- */
  server.registerTool(
    "tally_trial_balance",
    {
      title: "Trial balance",
      description:
        "Trial balance computed from ledger closing balances rolled up through the group tree. level=primary gives the primary groups (with Asset/Liability/Income/Expense nature), group gives each immediate group, ledger lists every ledger. Dr/Cr totals are returned so you can see if it balances. Note: stock-in-hand valuation is not a ledger, so closing stock is excluded exactly like Tally's own TB.",
      inputSchema: {
        company,
        from: isoDate("Period start"),
        to: isoDate("As-on / period end"),
        level: z.enum(["primary", "group", "ledger"]).default("primary"),
        group: z.string().optional().describe("Restrict to this group (sub-groups included)"),
        hideZero: z.boolean().default(true),
        limit: limitArg,
        offset: offsetArg,
      },
      annotations: READ,
    },
    async (a) =>
      guard(async () => {
        const ledgers = await listLedgers({ company: a.company, group: a.group, from: a.from, to: a.to });
        const resolve = await groupResolver(a.company);
        const rows = ledgers.map((l) => {
          const r = resolve(l.group as string);
          return { name: String(l.name), group: String(l.group), closing: l.closing as number, primary: r.primary, nature: r.nature as string | null };
        });
        const filtered = a.hideZero ? rows.filter((r) => r.closing !== 0) : rows;
        const dr = round2(filtered.filter((r) => r.closing < 0).reduce((s, r) => s - r.closing, 0));
        const cr = round2(filtered.filter((r) => r.closing > 0).reduce((s, r) => s + r.closing, 0));
        const totals = { totalDebit: dr, totalCredit: cr, difference: round2(dr - cr), balanced: Math.abs(dr - cr) < 0.02 };
        if (a.level === "ledger") {
          const out = filtered.map((r) => ({ ledger: r.name, group: r.group, primaryGroup: r.primary, debit: r.closing < 0 ? round2(-r.closing) : 0, credit: r.closing > 0 ? round2(r.closing) : 0 }));
          return ok({ ...totals, ...page(out, a.limit, a.offset) });
        }
        const keyOf = (r: (typeof filtered)[number]) => (a.level === "primary" ? r.primary : r.group);
        const agg = new Map<string, { debit: number; credit: number; nature: string | null; primary: string; ledgers: number }>();
        for (const r of filtered) {
          const k = keyOf(r);
          const cur = agg.get(k) ?? { debit: 0, credit: 0, nature: r.nature, primary: r.primary, ledgers: 0 };
          if (r.closing < 0) cur.debit += -r.closing;
          else cur.credit += r.closing;
          cur.ledgers += 1;
          agg.set(k, cur);
        }
        const out = [...agg.entries()].map(([group, r]) => ({
          group,
          ...(a.level === "group" ? { primaryGroup: r.primary } : {}),
          nature: r.nature,
          ledgers: r.ledgers,
          debit: round2(r.debit),
          credit: round2(r.credit),
          net: round2(r.credit - r.debit),
        }));
        return ok({ ...totals, ...page(out, a.limit, a.offset) });
      })
  );

  /* ---------- outstandings ---------- */
  server.registerTool(
    "tally_outstandings",
    {
      title: "Outstanding bills & ageing",
      description:
        "Bill-wise receivables (Sundry Debtors) or payables (Sundry Creditors) as on a date, with due dates, overdue days and an ageing summary by party. Uses Tally's Bills Receivable / Bills Payable reports.",
      inputSchema: {
        company,
        kind: z.enum(["receivable", "payable"]),
        asOn: isoDate("As-on date").optional().describe("Defaults to Tally's current date"),
        party: z.string().optional().describe("Party name substring"),
        view: z.enum(["summary", "bills"]).default("summary").describe("summary = ageing per party; bills = individual bills"),
        limit: limitArg,
        offset: offsetArg,
      },
      annotations: READ,
    },
    async (a) =>
      guard(async () => {
        let bills = await getBills(a.kind, a.asOn, a.company);
        if (a.party) bills = bills.filter((b) => b.party.toLowerCase().includes(a.party!.toLowerCase()));
        const total = round2(bills.reduce((s, b) => s + b.pending, 0));
        if (a.view === "bills") {
          return ok({ kind: a.kind, billCount: bills.length, totalPending: total, ...page(bills, a.limit, a.offset) });
        }
        const byParty = new Map<string, Record<string, number>>();
        for (const b of bills) {
          const cur = byParty.get(b.party) ?? { total: 0, notDue: 0, "1-30": 0, "31-60": 0, "61-90": 0, "90+": 0 };
          cur.total += b.pending;
          cur[bucket(b.overdueDays)] += b.pending;
          byParty.set(b.party, cur);
        }
        const rows = sortDesc(
          [...byParty.entries()].map(([party, r]) => ({ party, ...Object.fromEntries(Object.entries(r).map(([k, v]) => [k, round2(v)])) })),
          (r) => Math.abs((r as any).total)
        );
        return ok({ kind: a.kind, parties: rows.length, billCount: bills.length, totalPending: total, ...page(rows, a.limit, a.offset) });
      })
  );

  /* ---------- day book ---------- */
  server.registerTool(
    "tally_daybook",
    {
      title: "Day book",
      description: "Day book for a date or range: per-voucher-type counts and totals plus the voucher list (all types unless filtered).",
      inputSchema: {
        company,
        from: isoDate("From"),
        to: isoDate("To").optional().describe("Defaults to 'from' (single day)"),
        voucherType: z.string().optional(),
        includeEntries: z.boolean().default(false).describe("Include ledger entries of each voucher"),
        limit: limitArg,
        offset: offsetArg,
      },
      annotations: READ,
    },
    async (a) =>
      guard(async () => {
        const res = await getVouchers({ company: a.company, from: a.from, to: a.to ?? a.from, voucherType: a.voucherType, includeCancelled: true, maxRows: 50000 });
        const byType = new Map<string, { count: number; value: number; cancelled: number }>();
        for (const v of res.vouchers) {
          const c = byType.get(v.type) ?? { count: 0, value: 0, cancelled: 0 };
          c.count += 1;
          if (v.cancelled) c.cancelled += 1;
          else c.value += v.amount;
          byType.set(v.type, c);
        }
        const summary = [...byType.entries()].map(([type, c]) => ({ type, vouchers: c.count, cancelled: c.cancelled, value: round2(c.value) }));
        const list = res.vouchers.map((v) => ({
          date: v.date,
          type: v.type,
          number: v.number,
          party: v.party,
          amount: round2(v.amount),
          cancelled: v.cancelled,
          narration: v.narration,
          ...(a.includeEntries ? { entries: v.ledgerEntries.map((e) => ({ ledger: e.ledger, side: e.side, amount: round2(Math.abs(e.amount)) })) } : {}),
        }));
        return ok({ summary, ...page(list, a.limit, a.offset) });
      })
  );
}
