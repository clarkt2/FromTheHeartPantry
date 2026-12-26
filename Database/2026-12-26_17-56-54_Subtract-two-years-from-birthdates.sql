-- Subtract 2 years from each non-null BIRTHDAY in CLIENTS and HOUSEHOLD_MEMBERS.

UPDATE clients
SET birthday = ADD_MONTHS(birthday, -24),
    modified_by = USER,
    modified_at = SYSTIMESTAMP
WHERE birthday IS NOT NULL;

UPDATE household_members
SET birthday = ADD_MONTHS(birthday, -24),
    modified_by = USER,
    modified_at = SYSTIMESTAMP
WHERE birthday IS NOT NULL;

COMMIT;
