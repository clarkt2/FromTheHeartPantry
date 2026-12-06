-- Issue #7: Record user and timestamp of record changes
-- Adds CREATED_BY, CREATED_AT, MODIFIED_BY, and MODIFIED_AT columns
-- Existing rows are preserved with NULL values for the new columns.

ALTER TABLE assistance_provided ADD (
    created_by  VARCHAR2(255),
    created_at  TIMESTAMP,
    modified_by VARCHAR2(255),
    modified_at TIMESTAMP
);

ALTER TABLE clients ADD (
    created_by  VARCHAR2(255),
    created_at  TIMESTAMP,
    modified_by VARCHAR2(255),
    modified_at TIMESTAMP
);

ALTER TABLE distributions ADD (
    created_by  VARCHAR2(255),
    created_at  TIMESTAMP,
    modified_by VARCHAR2(255),
    modified_at TIMESTAMP
);

ALTER TABLE household_members ADD (
    created_by  VARCHAR2(255),
    created_at  TIMESTAMP,
    modified_by VARCHAR2(255),
    modified_at TIMESTAMP
);

ALTER TABLE items ADD (
    created_by  VARCHAR2(255),
    created_at  TIMESTAMP,
    modified_by VARCHAR2(255),
    modified_at TIMESTAMP
);
