import "server-only";

import { readFile } from "node:fs/promises";
import path from "node:path";
import { PDFDocument, StandardFonts, rgb, setCharacterSpacing, type Color, type PDFFont } from "pdf-lib";

import { CONTACT } from "@/lib/contact";
import { formatDateTime, formatMoney, formatPaymentMethod } from "@/lib/payment-options";

/**
 * One invoice as a one-page A4 PDF: the same sheet `components/payment/Invoice.tsx`
 * prints from the "Download invoice (PDF)" button, drawn on the server so it can
 * be emailed. Sizes are the on-screen pixels × 0.75, which is how the browser
 * prints them, so the two read the same.
 *
 * ponytail: built-in Helvetica only covers Latin text; a name in Arabic or
 * Devanagari prints as "?". Embed a Unicode font (with shaping) if those appear.
 */

export type InvoicePdfPayment = {
  orderId: string;
  amount: unknown;
  currency: string;
  paidAt: Date | null;
  createdAt: Date;
  customerName: string;
  customerEmail: string;
  customerPhone: string | null;
  paymentMethod: string | null;
  gatewayPaymentId: string | null;
  bankReference: string | null;
  note: string | null;
  tutorName: string | null;
};

const hex = (h: string) => rgb(parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255);
const C = {
  brand: hex("#1c47a8"),
  navy: hex("#13254a"),
  ink: hex("#0f172a"),
  s500: hex("#64748b"),
  s600: hex("#475569"),
  line: hex("#e2e8f0"),
  line2: hex("#f1f5f9"),
  tint: hex("#eef3fc"),
  soft: hex("#f8fafc"),
  green: hex("#059669"),
  white: rgb(1, 1, 1),
};

const W = 595.28; // A4
const H = 841.89;
const M = 34; // 12mm, the print stylesheet's @page margin
const X0 = M;
const CW = W - 2 * M;
const IX = X0 + 30; // sm:px-10
const IW = CW - 60;

let logoBytes: Promise<Uint8Array | null> | null = null;
/** `public/` ships with the deploy; a missing file costs the logo, not the invoice. */
const logo = () =>
  (logoBytes ??= readFile(path.join(process.cwd(), "public/images/logo-invoice.png"))
    .then((bytes) => new Uint8Array(bytes))
    .catch(() => null));

export async function invoicePdf(p: InvoicePdfPayment, copy: "user" | "owner" = "user"): Promise<Uint8Array> {
  const owner = copy === "owner";
  const doc = await PDFDocument.create();
  doc.setTitle(`IB Gram ${owner ? "Owner" : "User"} Invoice ${p.orderId}`);
  doc.setAuthor("IB Gram");
  const page = doc.addPage([W, H]);
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const mono = await doc.embedFont(StandardFonts.Courier);
  const charset = new Set(regular.getCharacterSet());

  const clean = (s: string) =>
    [...s.replace(/[   ]/g, " ")].map((ch) => (charset.has(ch.codePointAt(0)!) ? ch : "?")).join("");

  type Style = { size: number; font?: PDFFont; color?: Color; align?: "left" | "right" | "center"; spacing?: number };
  const widthOf = (s: string, o: Style) => (o.font ?? regular).widthOfTextAtSize(s, o.size) + (o.spacing ?? 0) * Math.max(0, s.length - 1);

  /** One line with its TOP at `top`. `x` is the left edge, the right edge for "right", the middle for "center". */
  function text(raw: string, x: number, top: number, o: Style) {
    const s = clean(raw);
    const w = widthOf(s, o);
    const left = o.align === "right" ? x - w : o.align === "center" ? x - w / 2 : x;
    if (o.spacing) page.pushOperators(setCharacterSpacing(o.spacing));
    page.drawText(s, { x: left, y: top - o.size * 0.8, size: o.size, font: o.font ?? regular, color: o.color ?? C.ink });
    if (o.spacing) page.pushOperators(setCharacterSpacing(0));
  }

  /** Word-wrapped lines; a word too long for the width is cut, like CSS break-all. */
  function wrap(raw: string, width: number, o: Style): string[] {
    const lines: string[] = [];
    let line = "";
    for (const word of clean(raw).split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (widthOf(next, o) <= width) {
        line = next;
        continue;
      }
      if (line) lines.push(line);
      line = word;
      while (widthOf(line, o) > width && line.length > 1) {
        let cut = line.length - 1;
        while (cut > 1 && widthOf(line.slice(0, cut), o) > width) cut--;
        lines.push(line.slice(0, cut));
        line = line.slice(cut);
      }
    }
    if (line) lines.push(line);
    return lines.length ? lines : [""];
  }

  /** Draws wrapped text and returns the height it took. */
  function para(raw: string, x: number, top: number, width: number, o: Style): number {
    const lead = o.size * 1.4;
    const lines = wrap(raw, width, o);
    lines.forEach((line, i) => text(line, x, top - i * lead, o));
    return lines.length * lead;
  }

  /** A rectangle by its top-left corner, optionally rounded. */
  function box(x: number, top: number, w: number, h: number, o: { fill?: Color; border?: Color; r?: number }) {
    const r = Math.min(o.r ?? 0, h / 2);
    const d = `M ${r} 0 H ${w - r} Q ${w} 0 ${w} ${r} V ${h - r} Q ${w} ${h} ${w - r} ${h} H ${r} Q 0 ${h} 0 ${h - r} V ${r} Q 0 0 ${r} 0 Z`;
    page.drawSvgPath(d, { x, y: top, color: o.fill, borderColor: o.border, borderWidth: o.border ? 0.75 : 0 });
  }

  const hline = (x: number, y: number, w: number, color: Color, thickness = 0.75) =>
    page.drawLine({ start: { x, y }, end: { x: x + w, y }, thickness, color });

  const caption = (s: string, x: number, top: number, align: Style["align"] = "left") =>
    text(s.toUpperCase(), x, top, { size: 8.25, font: bold, color: C.s500, spacing: 1.15, align });

  /** A definition-list row: term on the left, value on the right, a hairline under all but the last. */
  function dlRows(rows: Array<[string, string, boolean]>, x: number, top: number, width: number): number {
    let y = top;
    rows.forEach(([term, value, isMono], i) => {
      const o: Style = isMono ? { size: 9.75, font: mono } : { size: 10.5 };
      text(term, x, y - 6, { size: 10.5, color: C.s500 });
      const h = Math.max(para(value, x + 108, y - 6 - (isMono ? 0.5 : 0), width - 108, o), 10.5 * 1.4);
      y -= h + 12;
      if (i < rows.length - 1) hline(x, y, width, C.line2);
    });
    return top - y;
  }

  const amount = formatMoney(Number(p.amount), p.currency);
  const date = formatDateTime(p.paidAt ?? p.createdAt);
  let y = H - M;

  // Brand bar.
  box(X0, y, CW, 4.5, { fill: C.brand });
  y -= 4.5 + 18;

  // Header: logo and name on the left, title and date on the right.
  const logoPng = await logo();
  if (logoPng) {
    const image = await doc.embedPng(logoPng);
    page.drawImage(image, { x: IX, y: y - 36, width: 36, height: 36 });
  }
  const nameX = logoPng ? IX + 45 : IX;
  text("IB Gram", nameX, y - 5, { size: 13.5, font: bold, color: C.navy });
  text("IB & IGCSE online tutoring", nameX, y - 22, { size: 9, color: C.s500 });
  text(owner ? "Invoice · Owner copy" : "Tax invoice", IX + IW, y - 1, { size: 18, font: bold, color: C.navy, align: "right" });
  text(date, IX + IW, y - 24, { size: 9, color: C.s500, align: "right" });
  y -= 36 + 15;

  if (owner) {
    y -= dlRows(
      [
        ["Invoice no.", p.orderId, true],
        ["Invoice date", date, false],
        ["Customer", p.customerName, false],
      ],
      IX,
      y,
      IW,
    );
    y -= 15;
    box(IX, y, IW, 46, { fill: C.soft, r: 9 });
    text("Amount paid", IX + 15, y - 18, { size: 10.5, color: C.s600 });
    text(amount, IX + IW - 15, y - 13, { size: 18, font: bold, color: C.navy, align: "right" });
    y -= 46 + 18;
  } else {
    // The amount first: it is what the reader came for.
    box(IX, y, IW, 62, { fill: C.tint, r: 9 });
    caption("Amount paid", IX + 15, y - 12);
    text(amount, IX + 15, y - 27, { size: 22.5, font: bold, color: C.navy });
    const pillText = "PAID";
    const pillW = 10.5 + 4.5 + 4.5 + widthOf(pillText, { size: 9, font: bold, spacing: 0.4 }) + 10.5;
    const pillX = IX + IW - 15 - pillW;
    box(pillX, y - 20.5, pillW, 21, { fill: C.green, r: 10.5 });
    page.drawCircle({ x: pillX + 10.5 + 2.25, y: y - 31, size: 2.25, color: C.white });
    text(pillText, pillX + 10.5 + 9, y - 26.5, { size: 9, font: bold, color: C.white, spacing: 0.4 });
    y -= 62 + 24;

    // Billed to / sold by.
    const colW = (IW - 18) / 2;
    const col2 = IX + colW + 18;
    caption("Billed to", IX, y);
    caption("Sold by", col2, y);
    let left = y - 8.25 - 6;
    left -= para(p.customerName, IX, left, colW, { size: 12, font: bold });
    left -= para(p.customerEmail, IX, left - 1.5, colW, { size: 10.5, color: C.s600 }) + 1.5;
    if (p.customerPhone) left -= para(p.customerPhone, IX, left, colW, { size: 10.5, color: C.s600 });
    let right = y - 8.25 - 6;
    right -= para("IB Gram", col2, right, colW, { size: 12, font: bold });
    for (const line of [
      `${CONTACT.addressLine1}, ${CONTACT.addressLine2}`,
      `${CONTACT.addressCity}, ${CONTACT.addressState} ${CONTACT.addressPostal}`,
      CONTACT.email,
    ]) {
      right -= para(line, col2, right, colW, { size: 10.5, color: C.s600 });
    }
    y = Math.min(left, right) - 24;

    // Payment details.
    caption("Payment details", IX, y);
    y -= 8.25 + 3;
    const facts = (
      [
        ["Invoice no.", p.orderId, true],
        ["Invoice date", date, false],
        ["Payment method", formatPaymentMethod(p.paymentMethod), false],
        ["Transaction ID", p.gatewayPaymentId, true],
        ["Bank reference", p.bankReference, true],
      ] as Array<[string, string | null, boolean]>
    ).filter((row): row is [string, string, boolean] => Boolean(row[1]));
    const factsH = dlRows(facts, IX + 12, y, IW - 24);
    box(IX, y, IW, factsH, { border: C.line, r: 9 });
    y -= factsH + 24;

    // The line item.
    caption("Description", IX, y - 6);
    caption("Amount", IX + IW, y - 6, "right");
    y -= 6 + 8.25 + 6;
    hline(IX, y, IW, C.navy, 1.5);
    y -= 12;
    let item = para(p.note || "IB / IGCSE tutoring services", IX, y, IW - 132, { size: 10.5, font: bold });
    if (p.tutorName) item += 3 + para(`Tutor: ${p.tutorName}`, IX, y - item - 3, IW - 132, { size: 9, color: C.s500 });
    text(amount, IX + IW, y, { size: 10.5, font: bold, align: "right" });
    y -= item + 12;
    hline(IX, y, IW, C.line);
    y -= 12;

    // Totals.
    const tX = IX + IW - 240;
    text("Subtotal", tX, y, { size: 10.5, color: C.s600 });
    text(amount, IX + IW, y, { size: 10.5, color: C.s600, align: "right" });
    y -= 10.5 * 1.4 + 6;
    box(tX, y, 240, 34, { fill: C.navy, r: 6 });
    text("Total paid", tX + 12, y - 12, { size: 10.5, font: bold, color: C.white });
    text(amount, IX + IW - 12, y - 10, { size: 13.5, font: bold, color: C.white, align: "right" });
    y -= 34 + 24;

    text("Thank you for learning with IB Gram. We are here whenever you need us.", W / 2, y, {
      size: 10.5,
      font: bold,
      color: C.s500,
      align: "center",
    });
    y -= 10.5 * 1.4 + 24;
  }

  // Footer band.
  const foot = owner
    ? "IB Gram internal copy. Computer-generated invoice."
    : `Computer-generated invoice, no signature needed. Questions? ${CONTACT.email} · ${CONTACT.phoneDisplay}`;
  const footLines = wrap(foot, IW, { size: 9 });
  const footH = 24 + footLines.length * 9 * 1.4;
  box(X0, y, CW, footH, { fill: C.soft });
  hline(X0, y, CW, C.line);
  footLines.forEach((line, i) => text(line, W / 2, y - 12 - i * 9 * 1.4, { size: 9, color: C.s500, align: "center" }));

  return doc.save();
}
