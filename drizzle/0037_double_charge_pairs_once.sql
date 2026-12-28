-- Charges on the same day had no fixed order, so later syncs recorded the same
-- charges again as a different pair. Keep each charge in one pair: ones a
-- person settled first, then the oldest.
DO $$
DECLARE
  p record;
  seen uuid[] := '{}';
BEGIN
  FOR p IN SELECT "id", "first_id", "second_id" FROM "finance_double_charges" ORDER BY ("status" = 'open'), "created_at", "id" LOOP
    IF p.first_id = ANY(seen) OR p.second_id = ANY(seen) THEN
      DELETE FROM "finance_double_charges" WHERE "id" = p.id;
    ELSE
      seen := seen || p.first_id || p.second_id;
    END IF;
  END LOOP;
END $$;
