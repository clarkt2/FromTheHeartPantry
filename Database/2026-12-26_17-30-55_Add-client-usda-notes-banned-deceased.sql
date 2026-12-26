-- Add USDA qualification dates, notes, and banned/deceased flags to CLIENTS table.
-- BANNED and DECEASED default to 'N' and are restricted to 'Y' or 'N'.

ALTER TABLE clients ADD (
    usda_qualified_date DATE,
    new_usda_date       DATE,
    notes               VARCHAR2(2000),
    banned              CHAR(1) DEFAULT 'N' NOT NULL,
    deceased            CHAR(1) DEFAULT 'N' NOT NULL,
    CONSTRAINT clients_banned_ck CHECK ( banned IN ( 'Y', 'N' ) ),
    CONSTRAINT clients_deceased_ck CHECK ( deceased IN ( 'Y', 'N' ) )
);
