-- A payment arriving on a credit card ("AUTOMATIC PAYMENT - THANK YOU") is the
-- other half of a card payment from a bank account, which 0033 already made a
-- transfer. Left as is, it counted as negative spending (same rule as
-- ingest/merchant.ts isCardPaymentReceived).
UPDATE "finance_transactions" AS t SET "is_transfer" = true
FROM "finance_accounts" AS a
WHERE a."id" = t."account_id"
  AND a."kind" IN ('credit', 'business_credit')
  AND t."is_transfer" = false
  AND t."amount" > 0
  AND (t."description" ~* '\m(payment|pymt|pmt|thank you|autopay)\M' OR t."merchant" ~* '\m(payment|pymt|pmt|thank you|autopay)\M');
