-- Add persistent Oracle session store table for express-session.
-- Prevents user logouts when PM2 restarts or deploys the application.

CREATE TABLE user_sessions (
    sid          VARCHAR2(255) NOT NULL,
    session_data CLOB NOT NULL,
    expires_at   TIMESTAMP NOT NULL,
    created_at   TIMESTAMP DEFAULT SYSTIMESTAMP NOT NULL,
    modified_at  TIMESTAMP DEFAULT SYSTIMESTAMP NOT NULL,
    CONSTRAINT user_sessions_pk PRIMARY KEY ( sid )
);

CREATE INDEX user_sessions_expires_idx
    ON user_sessions ( expires_at );
