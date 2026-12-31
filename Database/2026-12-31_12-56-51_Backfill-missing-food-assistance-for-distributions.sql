-- Backfill missing Food assistance records (ASSISTANCE_CODE = 10) for any client
-- and distribution date that already has records in DISTRIBUTIONS.

INSERT INTO assistance_provided (
    client_number,
    assistance_date,
    assistance_code,
    additional_assistance,
    created_by,
    created_at,
    modified_by,
    modified_at
)
SELECT DISTINCT
    d.client_number,
    TRUNC(d.distribution_date),
    10,
    NULL,
    USER,
    SYSTIMESTAMP,
    USER,
    SYSTIMESTAMP
FROM distributions d
WHERE NOT EXISTS (
    SELECT 1
    FROM assistance_provided ap
    WHERE ap.client_number = d.client_number
      AND TRUNC(ap.assistance_date) = TRUNC(d.distribution_date)
      AND ap.assistance_code = 10
);

COMMIT;