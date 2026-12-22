-- Add BIRTHDAY column to CLIENTS and HOUSEHOLD_MEMBERS tables.
-- Age is calculated from BIRTHDAY as a read-only value in the application.
-- Existing HOUSEHOLD_MEMBERS.AGE values are preserved for records that do not yet have a BIRTHDAY.

ALTER TABLE clients ADD (
    birthday DATE
);

ALTER TABLE household_members ADD (
    birthday DATE
);
