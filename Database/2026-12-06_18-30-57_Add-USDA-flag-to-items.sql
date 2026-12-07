-- Add USDA / Non-USDA item category support
-- Creates ITEM_CATEGORY table with SEQUENCE ordering (USDA = 1, Non-USDA = 2)
-- Alters ITEMS to add ITEM_CATEGORY_CODE referencing ITEM_CATEGORY and sets all existing items to USDA.

CREATE TABLE item_category (
    item_category_code NUMBER(5) NOT NULL,
    item_category      VARCHAR2(80) NOT NULL,
    sequence           NUMBER(5) NOT NULL,
    created_by         VARCHAR2(255),
    created_at         TIMESTAMP,
    modified_by        VARCHAR2(255),
    modified_at        TIMESTAMP,
    CONSTRAINT item_category_pk PRIMARY KEY ( item_category_code ),
    CONSTRAINT item_category_uk UNIQUE ( item_category )
);

INSERT INTO item_category (
    item_category_code,
    item_category,
    sequence,
    created_by,
    created_at,
    modified_by,
    modified_at
) VALUES (
    10,
    'USDA',
    1,
    USER,
    SYSTIMESTAMP,
    USER,
    SYSTIMESTAMP
);

INSERT INTO item_category (
    item_category_code,
    item_category,
    sequence,
    created_by,
    created_at,
    modified_by,
    modified_at
) VALUES (
    20,
    'Non-USDA',
    2,
    USER,
    SYSTIMESTAMP,
    USER,
    SYSTIMESTAMP
);

ALTER TABLE items ADD (
    item_category_code NUMBER(5)
);

UPDATE items
SET item_category_code = 10;

COMMIT;

ALTER TABLE items MODIFY (
    item_category_code DEFAULT 10 NOT NULL
);

ALTER TABLE items
    ADD CONSTRAINT items_item_category_fk
        FOREIGN KEY ( item_category_code )
            REFERENCES item_category ( item_category_code );
