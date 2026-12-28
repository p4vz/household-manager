-- Two charges on the same day had no fixed order, so a later sync could record
-- the same pair again the other way round. Keep one row per pair: the one a
-- person settled if there is one, otherwise the oldest.
DELETE FROM "finance_double_charges" AS d
USING "finance_double_charges" AS k
WHERE d."first_id" = k."second_id"
  AND d."second_id" = k."first_id"
  AND ((d."status" <> 'open'), -extract(epoch FROM d."updated_at"), d."id")
    < ((k."status" <> 'open'), -extract(epoch FROM k."updated_at"), k."id");
