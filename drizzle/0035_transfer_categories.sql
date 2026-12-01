-- Rows a person or Claude categorized as a transfer or card payment move money
-- between household accounts (categorize/run.ts now sets this as it goes).
UPDATE "finance_transactions" SET "is_transfer" = true
WHERE "is_transfer" = false AND "category" ~* '^(transfers?|credit card payment)\M';
--> statement-breakpoint
-- A payment arriving on a loan (the mortgage) is the other half of the payment
-- from checking, which already counts as spending.
UPDATE "finance_transactions" AS t SET "is_transfer" = true
FROM "finance_accounts" AS a
WHERE a."id" = t."account_id"
  AND a."kind" = 'loan'
  AND t."is_transfer" = false
  AND t."amount" > 0
  AND (t."description" ~* '\m(payment|pymt|pmt|thank you|autopay)\M' OR t."merchant" ~* '\m(payment|pymt|pmt|thank you|autopay)\M');
