import type { Draft } from "./nanti-import";

export const invoiceWorkflow = "invoice-review-v1";

export function wibInstant(date: string, clock: string) {
  if (!/^\d{4}-\d\d-\d\d$/.test(date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(clock)) return null;
  const local = new Date(date + "T" + clock + ":00Z");
  if (!Number.isFinite(local.getTime()) || local.toISOString().slice(0, 10) !== date) return null;
  return new Date(local.getTime() - 7 * 3600000).toISOString();
}

export function wibLocal(instant: string) {
  return new Date(Date.parse(instant) + 7 * 3600000).toISOString().slice(0, 16);
}

export function invoiceFromPaste(raw: string): Draft | null {
  if (raw.length > 500) return null;
  const match =
    /^(Bu|Pak) ([\p{L}]+(?: [\p{L}]+)?) janji kirim invoice (\d{1,2}) ([a-z]+) (\d{4}) jam (\d{1,2}[.:]\d\d) WIB[.,!]?\s*(?:ralat[, ]+jam (\d{1,2}[.:]\d\d) WIB[.!]?)?\s*(?:kalau belum masuk,? )?ingetin (?:gue|aku|saya) (?:pas jam itu|saat itu) (?:buat |untuk )?follow up[.!]?$/iu.exec(
      raw.trim(),
    );
  if (!match) return null;
  const month =
    "januari februari maret april mei juni juli agustus september oktober november desember"
      .split(" ")
      .indexOf(match[4]!.toLowerCase()) + 1;
  const date = [match[5], String(month).padStart(2, "0"), match[3]!.padStart(2, "0")].join("-");
  const time = (match[7] ?? match[6]!).replace(".", ":").padStart(5, "0");
  const at = wibInstant(date, time);
  if (!at) return null;
  const person = match[1] + " " + match[2];
  return {
    kind: "waiting",
    priority: "medium",
    title: "Invoice dari " + person,
    person,
    who: person,
    whenParsed: date,
    dueTime: time,
    when: date + " " + time + " WIB",
    dueOffsetDays: null,
    org: null,
    project: null,
    source: "Impor percakapan",
    quote: raw,
    aiNote: "Periksa invoice pada waktu yang disepakati.",
    confidence: 0.95,
    invoiceCheckAt: at,
  };
}

export function pendingInvoice(row: Record<string, unknown>) {
  if (
    row["status"] !== "waiting" ||
    row["auto_follow_up_enabled"] !== true ||
    typeof row["follow_up_at"] !== "string" ||
    typeof row["follow_up_version"] !== "string" ||
    row["draft_version"] !== row["follow_up_version"] ||
    typeof row["pending_draft"] !== "string"
  )
    return undefined;
  return { text: row["pending_draft"], at: row["follow_up_at"], version: row["follow_up_version"] };
}

export interface InvoiceCandidate {
  id: string;
  user_id: string;
  follow_up_at: string;
  follow_up_version: string;
  approved_range?: unknown;
}

export function externalDraftInput(row: { approved_range?: unknown }) {
  const approvedRange = row.approved_range;
  const range =
    Array.isArray(approvedRange) &&
    approvedRange.length === 2 &&
    approvedRange.every((n) => Number.isSafeInteger(n) && n >= 0) &&
    approvedRange[0] <= approvedRange[1]
      ? approvedRange[0] + "–" + approvedRange[1]
      : null;
  return { topic: "invoice", range };
}

export function invoiceBody(input: ReturnType<typeof externalDraftInput>) {
  return (
    "Halo, boleh minta kabar terbaru tentang invoice yang dijanjikan?" +
    (input.range ? " Kisaran yang disepakati " + input.range + "." : "") +
    " Terima kasih."
  );
}

export async function prepareInvoice(
  row: InvoiceCandidate,
  now: Date,
  persist: (args: {
    p_id: string;
    p_user: string;
    p_version: string;
    p_at: string;
    p_tick: string;
    p_body: string;
  }) => Promise<boolean>,
) {
  if (!(Date.parse(row.follow_up_at) <= now.getTime())) return false;
  return persist({
    p_id: row.id,
    p_user: row.user_id,
    p_version: row.follow_up_version,
    p_at: row.follow_up_at,
    p_tick: now.toISOString(),
    p_body: invoiceBody(externalDraftInput(row)),
  });
}
