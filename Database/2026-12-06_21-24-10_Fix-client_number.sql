-- Rename misspelled CLIIENT_NUMBER column on HOUSEHOLD_MEMBERS to CLIENT_NUMBER.
-- Oracle automatically updates the primary key (HOUSEHOLD_MEMBERS_PK),
-- foreign key (HOUSEHOLD_MEMBERS_CLIENTS_FK), NOT NULL constraint, and indexes.

ALTER TABLE household_members
    RENAME COLUMN cliient_number TO client_number;
