const crypto = require('crypto');
const db = require('./db');
const { getEasternDateString } = require('../utils/datetime');

const PAIRING_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function normalizeDateStr(val) {
  if (!val) return getEasternDateString();
  const datePart = String(val).trim().split('T')[0];
  return /^\d{4}-\d{2}-\d{2}$/.test(datePart) ? datePart : getEasternDateString();
}

function generatePairingCode(length = 6) {
  let code = '';
  for (let i = 0; i < length; i++) {
    code += PAIRING_ALPHABET[crypto.randomInt(0, PAIRING_ALPHABET.length)];
  }
  return code;
}

// Globally available in-memory cache of the waiting and now serving lists.
// Automatically reloaded from the database on startup, date change, or any error.
const queueCache = {
  date: null,
  loaded: false,
  waiting: [],
  nowServing: []
};

function parsePaperTicket(val) {
  if (val === null || val === undefined || String(val).trim() === '') {
    return null;
  }
  const num = Number(String(val).trim());
  if (!Number.isInteger(num) || num < 1) {
    const err = new Error('Paper ticket must be a positive whole number.');
    err.statusCode = 400;
    throw err;
  }
  return num;
}

async function clearDuplicatePaperTickets(conn, dateStr, ticketNum, auditUser, exclude = {}) {
  if (ticketNum === null || ticketNum === undefined) return [];
  const targetDate = normalizeDateStr(dateStr);
  const binds = {
    target_date: targetDate,
    paper_ticket: ticketNum
  };
  let excludeSql = '';
  if (exclude.client_number !== undefined && exclude.client_number !== null && exclude.assistance_code !== undefined && exclude.assistance_code !== null) {
    if (exclude.original_date && normalizeDateStr(exclude.original_date) === targetDate) {
      excludeSql = ` AND NOT (client_number = :ex_client AND assistance_code = :ex_code)`;
      binds.ex_client = Number(exclude.client_number);
      binds.ex_code = Number(exclude.assistance_code);
    } else if (!exclude.original_date) {
      excludeSql = ` AND NOT (client_number = :ex_client AND assistance_code = :ex_code)`;
      binds.ex_client = Number(exclude.client_number);
      binds.ex_code = Number(exclude.assistance_code);
    }
  }

  const dupRes = await conn.execute(`
    SELECT client_number, assistance_code
    FROM assistance_provided
    WHERE TRUNC(assistance_date) = TO_DATE(:target_date, 'YYYY-MM-DD')
      AND paper_ticket = :paper_ticket
      ${excludeSql}
  `, binds);

  if (dupRes.rows.length > 0) {
    await conn.execute(`
      UPDATE assistance_provided
      SET paper_ticket = NULL,
          modified_by = :audit_user,
          modified_at = SYSTIMESTAMP
      WHERE TRUNC(assistance_date) = TO_DATE(:target_date, 'YYYY-MM-DD')
        AND paper_ticket = :paper_ticket
        ${excludeSql}
    `, {
      ...binds,
      audit_user: auditUser || null
    });
  }

  return dupRes.rows.map(r => ({
    client_number: Number(r.CLIENT_NUMBER),
    assistance_code: Number(r.ASSISTANCE_CODE)
  }));
}

function mapQueueRow(row) {
  const firstName = row.FIRST_NAME || '';
  const lastName = row.LAST_NAME || '';
  const rawTicket = row.PAPER_TICKET;
  const paperTicket = rawTicket === null || rawTicket === undefined ? null : Number(rawTicket);
  return {
    QUEUE_ID: row.QUEUE_ID,
    QUEUE_DATE: row.QUEUE_DATE,
    QUEUE_NUMBER: Number(row.QUEUE_NUMBER),
    PAPER_TICKET: paperTicket,
    CLIENT_NUMBER: Number(row.CLIENT_NUMBER),
    FIRST_NAME: firstName,
    LAST_NAME: lastName,
    CLIENT_NAME: `${firstName} ${lastName}`.trim(),
    STATUS: row.STATUS,
    CHECKED_IN_BY: row.CHECKED_IN_BY || null,
    CHECKED_IN_AT: row.CHECKED_IN_AT || null,
    SERVING_STARTED_BY: row.SERVING_STARTED_BY || null,
    SERVING_STARTED_AT: row.SERVING_STARTED_AT || null
  };
}

function compareQueueEntries(a, b) {
  const aHas = a.PAPER_TICKET !== null && a.PAPER_TICKET !== undefined;
  const bHas = b.PAPER_TICKET !== null && b.PAPER_TICKET !== undefined;
  if (aHas && bHas) {
    if (a.PAPER_TICKET !== b.PAPER_TICKET) return a.PAPER_TICKET - b.PAPER_TICKET;
  } else if (aHas && !bHas) {
    return -1;
  } else if (!aHas && bHas) {
    return 1;
  }
  const qDiff = (a.QUEUE_NUMBER || 0) - (b.QUEUE_NUMBER || 0);
  if (qDiff !== 0) return qDiff;
  return (a.CLIENT_NUMBER || 0) - (b.CLIENT_NUMBER || 0);
}

function sortQueueLists() {
  queueCache.waiting.sort(compareQueueEntries);
  queueCache.nowServing.sort(compareQueueEntries);
}

function cloneState() {
  return {
    date: queueCache.date,
    waiting: queueCache.waiting.map(item => ({ ...item })),
    nowServing: queueCache.nowServing.map(item => ({ ...item }))
  };
}

function markCacheDirty() {
  queueCache.loaded = false;
  queueCache.waiting = [];
  queueCache.nowServing = [];
}

async function reloadQueueIfLoaded(dateStr) {
  const targetDate = normalizeDateStr(dateStr);
  if (queueCache.loaded && queueCache.date === targetDate) {
    return reloadQueue(targetDate);
  }
  return null;
}

async function reloadQueue(dateStr) {
  const targetDate = normalizeDateStr(dateStr);
  const result = await db.execute(`
    SELECT
      q.queue_id,
      TO_CHAR(q.queue_date, 'YYYY-MM-DD') AS queue_date,
      q.queue_number,
      ap.paper_ticket,
      q.client_number,
      q.status,
      q.checked_in_by,
      q.checked_in_at,
      q.serving_started_by,
      q.serving_started_at,
      c.first_name,
      c.last_name
    FROM client_queue q
    JOIN clients c ON q.client_number = c.client_number
    LEFT JOIN assistance_provided ap
      ON ap.client_number = q.client_number
      AND TRUNC(ap.assistance_date) = TRUNC(q.queue_date)
      AND ap.assistance_code = 10
    WHERE TRUNC(q.queue_date) = TO_DATE(:queue_date, 'YYYY-MM-DD')
      AND q.status IN ('WAITING', 'SERVING')
      AND NVL(c.banned, 'N') = 'N'
      AND NVL(c.deceased, 'N') = 'N'
    ORDER BY ap.paper_ticket ASC NULLS LAST, q.queue_number ASC
  `, { queue_date: targetDate });

  const waiting = [];
  const nowServing = [];
  for (const row of result.rows || []) {
    const mapped = mapQueueRow(row);
    if (mapped.STATUS === 'WAITING') {
      waiting.push(mapped);
    } else if (mapped.STATUS === 'SERVING') {
      nowServing.push(mapped);
    }
  }

  queueCache.date = targetDate;
  queueCache.waiting = waiting;
  queueCache.nowServing = nowServing;
  queueCache.loaded = true;
  sortQueueLists();

  return cloneState();
}

async function getQueueState(dateStr) {
  const targetDate = normalizeDateStr(dateStr);
  try {
    if (!queueCache.loaded || queueCache.date !== targetDate || !Array.isArray(queueCache.waiting) || !Array.isArray(queueCache.nowServing)) {
      return await reloadQueue(targetDate);
    }
    return cloneState();
  } catch (err) {
    console.warn('[QUEUE] Cache error detected, reloading from database:', err.message);
    markCacheDirty();
    return await reloadQueue(targetDate);
  }
}

async function checkInClient(clientNumber, auditUser, dateStr) {
  const clientNum = Number(clientNumber);
  const targetDate = normalizeDateStr(dateStr);
  if (!Number.isFinite(clientNum)) {
    const err = new Error('Invalid client number.');
    err.statusCode = 400;
    throw err;
  }

  const conn = await db.getConnection();
  try {
    const clientRes = await conn.execute(
      `SELECT client_number, first_name, last_name, NVL(banned, 'N') AS banned, NVL(deceased, 'N') AS deceased FROM clients WHERE client_number = :client_number`,
      { client_number: clientNum }
    );
    const client = clientRes.rows[0];
    if (!client) {
      const err = new Error(`Client #${clientNum} not found.`);
      err.statusCode = 404;
      throw err;
    }
    if (client.BANNED === 'Y' || client.DECEASED === 'Y') {
      const reason = client.BANNED === 'Y' && client.DECEASED === 'Y'
        ? 'banned and deceased'
        : (client.BANNED === 'Y' ? 'banned' : 'deceased');
      const err = new Error(`Client #${clientNum} cannot be checked in because they are marked as ${reason}.`);
      err.statusCode = 409;
      throw err;
    }

    const existingRes = await conn.execute(`
      SELECT queue_id, queue_number, status
      FROM client_queue
      WHERE TRUNC(queue_date) = TO_DATE(:queue_date, 'YYYY-MM-DD')
        AND client_number = :client_number
        AND status IN ('WAITING', 'SERVING')
    `, {
      queue_date: targetDate,
      client_number: clientNum
    });

    if (existingRes.rows.length > 0) {
      const existing = existingRes.rows[0];
      const err = new Error(
        `Client #${clientNum} is already ${existing.STATUS === 'SERVING' ? 'being served' : 'checked in'}.`
      );
      err.statusCode = 409;
      throw err;
    }

    const maxRes = await conn.execute(`
      SELECT NVL(MAX(queue_number), 0) + 1 AS next_num
      FROM client_queue
      WHERE TRUNC(queue_date) = TO_DATE(:queue_date, 'YYYY-MM-DD')
    `, { queue_date: targetDate });
    const nextNum = Number(maxRes.rows[0].NEXT_NUM);

    // Check if client already has a Food assistance record with a paper ticket for this day
    const existingAssistRes = await conn.execute(`
      SELECT paper_ticket
      FROM assistance_provided
      WHERE client_number = :client_number
        AND TRUNC(assistance_date) = TO_DATE(:queue_date, 'YYYY-MM-DD')
        AND assistance_code = 10
    `, {
      client_number: clientNum,
      queue_date: targetDate
    });

    let paperTicket;
    if (existingAssistRes.rows.length > 0 && existingAssistRes.rows[0].PAPER_TICKET !== null && existingAssistRes.rows[0].PAPER_TICKET !== undefined) {
      paperTicket = Number(existingAssistRes.rows[0].PAPER_TICKET);
    } else {
      const maxTicketRes = await conn.execute(`
        SELECT NVL(MAX(paper_ticket), 0) + 1 AS next_ticket
        FROM assistance_provided
        WHERE TRUNC(assistance_date) = TO_DATE(:queue_date, 'YYYY-MM-DD')
      `, { queue_date: targetDate });
      paperTicket = Number(maxTicketRes.rows[0].NEXT_TICKET);

      if (existingAssistRes.rows.length > 0) {
        await conn.execute(`
          UPDATE assistance_provided
          SET paper_ticket = :paper_ticket,
              modified_by = :audit_user,
              modified_at = SYSTIMESTAMP
          WHERE client_number = :client_number
            AND TRUNC(assistance_date) = TO_DATE(:queue_date, 'YYYY-MM-DD')
            AND assistance_code = 10
        `, {
          paper_ticket: paperTicket,
          audit_user: auditUser || null,
          client_number: clientNum,
          queue_date: targetDate
        });
      } else {
        await conn.execute(`
          INSERT INTO assistance_provided (
            client_number, assistance_date, assistance_code, additional_assistance, paper_ticket,
            created_by, created_at, modified_by, modified_at
          ) VALUES (
            :client_number, TO_DATE(:queue_date, 'YYYY-MM-DD'), 10, NULL, :paper_ticket,
            :audit_user, SYSTIMESTAMP, :audit_user, SYSTIMESTAMP
          )
        `, {
          client_number: clientNum,
          queue_date: targetDate,
          paper_ticket: paperTicket,
          audit_user: auditUser || null
        });
      }
    }

    await conn.execute(`
      INSERT INTO client_queue (
        queue_date, queue_number, client_number, status,
        checked_in_by, checked_in_at,
        created_by, created_at, modified_by, modified_at
      ) VALUES (
        TO_DATE(:queue_date, 'YYYY-MM-DD'), :queue_number, :client_number, 'WAITING',
        :checked_in_by, SYSTIMESTAMP,
        :created_by, SYSTIMESTAMP, :modified_by, SYSTIMESTAMP
      )
    `, {
      queue_date: targetDate,
      queue_number: nextNum,
      client_number: clientNum,
      checked_in_by: auditUser || null,
      created_by: auditUser || null,
      modified_by: auditUser || null
    });

    await conn.commit();

    // Update in-memory cache; if anything fails, reload cleanly from DB.
    try {
      if (!queueCache.loaded || queueCache.date !== targetDate) {
        await reloadQueue(targetDate);
      } else {
        queueCache.waiting = queueCache.waiting.filter(w => w.CLIENT_NUMBER !== clientNum);
        queueCache.waiting.push({
          QUEUE_DATE: targetDate,
          QUEUE_NUMBER: nextNum,
          PAPER_TICKET: paperTicket,
          CLIENT_NUMBER: clientNum,
          FIRST_NAME: client.FIRST_NAME || '',
          LAST_NAME: client.LAST_NAME || '',
          CLIENT_NAME: `${client.FIRST_NAME || ''} ${client.LAST_NAME || ''}`.trim(),
          STATUS: 'WAITING',
          CHECKED_IN_BY: auditUser || null,
          CHECKED_IN_AT: new Date().toISOString(),
          SERVING_STARTED_BY: null,
          SERVING_STARTED_AT: null
        });
        sortQueueLists();
      }
    } catch (cacheErr) {
      console.warn('[QUEUE] Reloading cache after check-in error:', cacheErr.message);
      await reloadQueue(targetDate);
    }

    return {
      success: true,
      client_number: clientNum,
      queue_date: targetDate,
      queue_number: nextNum,
      paper_ticket: paperTicket,
      state: cloneState()
    };
  } catch (err) {
    try { await conn.rollback(); } catch (_) {}
    if (!err.statusCode) {
      markCacheDirty();
    }
    throw err;
  } finally {
    await conn.close();
  }
}

async function updatePaperTicket(clientNumber, paperTicketVal, auditUser, dateStr) {
  const clientNum = Number(clientNumber);
  const targetDate = normalizeDateStr(dateStr);
  if (!Number.isFinite(clientNum)) {
    const err = new Error('Invalid client number.');
    err.statusCode = 400;
    throw err;
  }
  const ticketNum = parsePaperTicket(paperTicketVal);

  const conn = await db.getConnection();
  try {
    const cleared = await clearDuplicatePaperTickets(conn, targetDate, ticketNum, auditUser, {
      client_number: clientNum,
      assistance_code: 10
    });

    await conn.execute(`
      MERGE INTO assistance_provided ap
      USING DUAL
      ON (
        ap.client_number = :client_number
        AND TRUNC(ap.assistance_date) = TO_DATE(:queue_date, 'YYYY-MM-DD')
        AND ap.assistance_code = 10
      )
      WHEN MATCHED THEN
        UPDATE SET
          ap.paper_ticket = :paper_ticket,
          ap.modified_by = :audit_user,
          ap.modified_at = SYSTIMESTAMP
      WHEN NOT MATCHED THEN
        INSERT (
          client_number, assistance_date, assistance_code, additional_assistance, paper_ticket,
          created_by, created_at, modified_by, modified_at
        ) VALUES (
          :client_number, TO_DATE(:queue_date, 'YYYY-MM-DD'), 10, NULL, :paper_ticket,
          :audit_user, SYSTIMESTAMP, :audit_user, SYSTIMESTAMP
        )
    `, {
      client_number: clientNum,
      queue_date: targetDate,
      paper_ticket: ticketNum,
      audit_user: auditUser || null
    });

    await conn.commit();

    const state = await reloadQueue(targetDate);
    return {
      success: true,
      client_number: clientNum,
      queue_date: targetDate,
      paper_ticket: ticketNum,
      cleared,
      state
    };
  } catch (err) {
    try { await conn.rollback(); } catch (_) {}
    if (!err.statusCode) {
      markCacheDirty();
    }
    throw err;
  } finally {
    await conn.close();
  }
}

async function startServingClient(clientNumber, auditUser, dateStr) {
  const clientNum = Number(clientNumber);
  const targetDate = normalizeDateStr(dateStr);
  if (!Number.isFinite(clientNum)) {
    const err = new Error('Invalid client number.');
    err.statusCode = 400;
    throw err;
  }

  const conn = await db.getConnection();
  try {
    const updateRes = await conn.execute(`
      UPDATE client_queue
      SET status = 'SERVING',
          serving_started_by = :audit_user,
          serving_started_at = SYSTIMESTAMP,
          modified_by = :audit_user,
          modified_at = SYSTIMESTAMP
      WHERE TRUNC(queue_date) = TO_DATE(:queue_date, 'YYYY-MM-DD')
        AND client_number = :client_number
        AND status = 'WAITING'
    `, {
      audit_user: auditUser || null,
      queue_date: targetDate,
      client_number: clientNum
    });

    const movedFromWaiting = updateRes.rowsAffected > 0;

    // Ensure a Food assistance record (assistance_code = 10) exists when moved to now serving
    if (movedFromWaiting) {
      await conn.execute(`
        MERGE INTO assistance_provided ap
        USING DUAL
        ON (
          ap.client_number = :client_number
          AND TRUNC(ap.assistance_date) = TO_DATE(:queue_date, 'YYYY-MM-DD')
          AND ap.assistance_code = 10
        )
        WHEN NOT MATCHED THEN
          INSERT (
            client_number, assistance_date, assistance_code, additional_assistance,
            created_by, created_at, modified_by, modified_at
          ) VALUES (
            :client_number, TO_DATE(:queue_date, 'YYYY-MM-DD'), 10, NULL,
            :audit_user, SYSTIMESTAMP, :audit_user, SYSTIMESTAMP
          )
      `, {
        client_number: clientNum,
        queue_date: targetDate,
        audit_user: auditUser || null
      });
    }

    await conn.commit();

    // Update cache; reload from DB if anything is inconsistent or errors
    try {
      if (!queueCache.loaded || queueCache.date !== targetDate) {
        await reloadQueue(targetDate);
      } else if (movedFromWaiting) {
        const idx = queueCache.waiting.findIndex(w => w.CLIENT_NUMBER === clientNum);
        if (idx >= 0) {
          const entry = queueCache.waiting.splice(idx, 1)[0];
          entry.STATUS = 'SERVING';
          entry.SERVING_STARTED_BY = auditUser || null;
          entry.SERVING_STARTED_AT = new Date().toISOString();
          queueCache.nowServing = queueCache.nowServing.filter(s => s.CLIENT_NUMBER !== clientNum);
          queueCache.nowServing.push(entry);
          sortQueueLists();
        } else {
          await reloadQueue(targetDate);
        }
      }
    } catch (cacheErr) {
      console.warn('[QUEUE] Reloading cache after serve error:', cacheErr.message);
      await reloadQueue(targetDate);
    }

    return {
      success: true,
      client_number: clientNum,
      queue_date: targetDate,
      movedFromWaiting,
      state: cloneState()
    };
  } catch (err) {
    try { await conn.rollback(); } catch (_) {}
    markCacheDirty();
    throw err;
  } finally {
    await conn.close();
  }
}

async function completeServingClient(clientNumber, auditUser, dateStr) {
  const clientNum = Number(clientNumber);
  const targetDate = normalizeDateStr(dateStr);
  if (!Number.isFinite(clientNum)) {
    const err = new Error('Invalid client number.');
    err.statusCode = 400;
    throw err;
  }

  const result = await db.execute(`
    UPDATE client_queue
    SET status = 'DONE',
        completed_by = :audit_user,
        completed_at = SYSTIMESTAMP,
        modified_by = :audit_user,
        modified_at = SYSTIMESTAMP
    WHERE TRUNC(queue_date) = TO_DATE(:queue_date, 'YYYY-MM-DD')
      AND client_number = :client_number
      AND status IN ('SERVING', 'WAITING')
  `, {
    audit_user: auditUser || null,
    queue_date: targetDate,
    client_number: clientNum
  });

  try {
    if (!queueCache.loaded || queueCache.date !== targetDate) {
      await reloadQueue(targetDate);
    } else {
      queueCache.nowServing = queueCache.nowServing.filter(s => s.CLIENT_NUMBER !== clientNum);
      queueCache.waiting = queueCache.waiting.filter(w => w.CLIENT_NUMBER !== clientNum);
    }
  } catch (cacheErr) {
    console.warn('[QUEUE] Reloading cache after done error:', cacheErr.message);
    await reloadQueue(targetDate);
  }

  return {
    success: true,
    client_number: clientNum,
    queue_date: targetDate,
    rowsAffected: result.rowsAffected,
    state: cloneState()
  };
}

async function removeWaitingClient(clientNumber, auditUser, dateStr) {
  const clientNum = Number(clientNumber);
  const targetDate = normalizeDateStr(dateStr);
  if (!Number.isFinite(clientNum)) {
    const err = new Error('Invalid client number.');
    err.statusCode = 400;
    throw err;
  }

  const result = await db.execute(`
    UPDATE client_queue
    SET status = 'DONE',
        completed_by = :audit_user,
        completed_at = SYSTIMESTAMP,
        modified_by = :audit_user,
        modified_at = SYSTIMESTAMP
    WHERE TRUNC(queue_date) = TO_DATE(:queue_date, 'YYYY-MM-DD')
      AND client_number = :client_number
      AND status = 'WAITING'
  `, {
    audit_user: auditUser || null,
    queue_date: targetDate,
    client_number: clientNum
  });

  try {
    if (!queueCache.loaded || queueCache.date !== targetDate) {
      await reloadQueue(targetDate);
    } else {
      queueCache.waiting = queueCache.waiting.filter(w => w.CLIENT_NUMBER !== clientNum);
    }
  } catch (cacheErr) {
    console.warn('[QUEUE] Reloading cache after remove error:', cacheErr.message);
    await reloadQueue(targetDate);
  }

  return {
    success: true,
    rowsAffected: result.rowsAffected,
    state: cloneState()
  };
}

// --- Status Screen Pairing (for TV / browser static URL /status) ---

async function getOrCreateStatusScreen(existingScreenId) {
  if (existingScreenId && /^[a-f0-9]{32,64}$/i.test(existingScreenId)) {
    const existingRes = await db.execute(`
      SELECT screen_id, pairing_code, authorized, screen_label,
             CASE WHEN authorized = '1' OR expires_at IS NULL OR expires_at > SYSTIMESTAMP THEN 1 ELSE 0 END AS is_valid
      FROM status_screen_tokens
      WHERE screen_id = :screen_id
    `, { screen_id: existingScreenId });

    const row = existingRes.rows[0];
    if (row && Number(row.IS_VALID) === 1) {
      return {
        screenId: row.SCREEN_ID,
        pairingCode: row.PAIRING_CODE,
        authorized: row.AUTHORIZED === '1',
        screenLabel: row.SCREEN_LABEL || null,
        isNew: false
      };
    }

    if (row && Number(row.IS_VALID) === 0) {
      const newCode = generatePairingCode(6);
      await db.execute(`
        UPDATE status_screen_tokens
        SET pairing_code = :pairing_code,
            authorized = '0',
            expires_at = SYSTIMESTAMP + INTERVAL '1' HOUR,
            modified_at = SYSTIMESTAMP
        WHERE screen_id = :screen_id
      `, {
        screen_id: existingScreenId,
        pairing_code: newCode
      });
      return {
        screenId: existingScreenId,
        pairingCode: newCode,
        authorized: false,
        screenLabel: row.SCREEN_LABEL || null,
        isNew: false
      };
    }
  }

  const screenId = crypto.randomBytes(24).toString('hex');
  const pairingCode = generatePairingCode(6);

  await db.execute(`
    INSERT INTO status_screen_tokens (
      screen_id, pairing_code, authorized, expires_at, created_at, modified_at
    ) VALUES (
      :screen_id, :pairing_code, '0', SYSTIMESTAMP + INTERVAL '1' HOUR, SYSTIMESTAMP, SYSTIMESTAMP
    )
  `, {
    screen_id: screenId,
    pairing_code: pairingCode
  });

  return {
    screenId,
    pairingCode,
    authorized: false,
    screenLabel: null,
    isNew: true
  };
}

async function authorizeStatusScreen(pairingCode, auditUser, screenLabel) {
  const cleanCode = String(pairingCode || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!cleanCode) {
    const err = new Error('Pairing code is required.');
    err.statusCode = 400;
    throw err;
  }

  const result = await db.execute(`
    UPDATE status_screen_tokens
    SET authorized = '1',
        authorized_by = :audit_user,
        authorized_at = SYSTIMESTAMP,
        screen_label = NVL(:screen_label, screen_label),
        expires_at = NULL,
        modified_at = SYSTIMESTAMP
    WHERE UPPER(pairing_code) = :pairing_code
      AND (authorized = '1' OR expires_at IS NULL OR expires_at > SYSTIMESTAMP)
  `, {
    audit_user: auditUser || null,
    screen_label: screenLabel ? String(screenLabel).trim().slice(0, 120) : null,
    pairing_code: cleanCode
  });

  if (result.rowsAffected === 0) {
    const err = new Error('Pairing code not found or has expired. Check the code displayed on the status screen.');
    err.statusCode = 404;
    throw err;
  }

  return { success: true, pairing_code: cleanCode };
}

module.exports = {
  normalizeDateStr,
  parsePaperTicket,
  clearDuplicatePaperTickets,
  reloadQueue,
  reloadQueueIfLoaded,
  getQueueState,
  checkInClient,
  updatePaperTicket,
  startServingClient,
  completeServingClient,
  removeWaitingClient,
  getOrCreateStatusScreen,
  authorizeStatusScreen
};
