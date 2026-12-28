/**
 * Deterministic merchant cleanup for raw bank descriptions. AI cleanup can
 * refine this later, but charts and rules work off this value.
 */
const PREFIXES = [
  /^(sq|tst|sp|pp|paypal|py|dd|ic|in|dnh|sms|bt|cke|tcb)\s?\*\s*/i,
  /^(pos|debit card|debit|checkcard|check card|purchase|recurring)\s+(purchase\s+)?(authorized\s+on\s+\d{1,2}\/\d{1,2}\s+)?/i,
  /^ach\s+(debit|credit)\s+/i,
];

export function normalizeMerchant(raw: string): string {
  let s = raw.replace(/\s+/g, " ").trim();
  for (const p of PREFIXES) s = s.replace(p, "");
  s = s
    .replace(/\s+\d{1,2}\/\d{1,2}(\/\d{2,4})?\b.*$/, "") // trailing dates and what follows
    .replace(/\s*#\s*\d+.*$/, "") // store numbers "#1234 ..."
    .replace(/\s+\d{3,}\b.*$/, "") // trailing reference numbers
    .replace(/[*]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!s) s = raw.trim();
  return s === s.toUpperCase() ? titleCase(s) : s;
}

function titleCase(s: string): string {
  return s.toLowerCase().replace(/\b([a-z])([a-z']*)/g, (_, a: string, b: string) => a.toUpperCase() + b);
}

const TRANSFER_HINTS =
  /\b(transfer|xfer|payment thank you|autopay|auto pay|online payment|credit card payment|epay|mobile payment)\b/i;

/**
 * Banks name a card payment after the card: "American Express Credit Card",
 * "Synchrony Credit Card". Paying a card moves money between household
 * accounts; the spending is the card's own charges.
 */
const CARD_PAYMENT = /\bcredit card$/i;

export function looksLikeTransfer(description: string, category?: string | null, merchant?: string | null): boolean {
  if (category && /^(transfer|credit card payment|transfers?)\b/i.test(category)) return true;
  if (merchant && CARD_PAYMENT.test(merchant.trim())) return true;
  return TRANSFER_HINTS.test(description);
}

/**
 * Money arriving on a credit card that is a payment ("AUTOMATIC PAYMENT -
 * THANK YOU", "INTERNET PAYMENT", "MOBILE PYMT"): the other half of a card
 * payment from a bank account. Not income, and not a refund that lowers
 * spending. Refunds carry the store's name, not these words.
 */
const CARD_PAYMENT_RECEIVED = /\b(payment|pymt|pmt|thank you|autopay)\b/i;

export function isCardPaymentReceived(kind: string | null | undefined, amount: number, description: string): boolean {
  // Cards, and loans: a mortgage payment is spending on the bank side only.
  return (kind === "credit" || kind === "business_credit" || kind === "loan") && amount > 0 && CARD_PAYMENT_RECEIVED.test(description);
}

/** Money sent out by Zelle or Venmo. Card payments and money in are not. */
export function isPersonPayment(text: string, amount: number): boolean {
  return amount < 0 && /\b(zelle|venmo)\b/i.test(text) && !/\bcredit card\b/i.test(text);
}

export { guessAccountKind } from "./account-kind";
