const express = require('express');
const router = express.Router();
const ExcelJS = require('exceljs');
const PDFDocument = require('pdfkit');
const oracledb = require('oracledb');
const db = require('../services/db');
const config = require('../config/environments');
const idcsService = require('../services/idcs');
const queueService = require('../services/queue');
const { requireAuth, requireGroup } = require('../middleware/auth');
const { getEasternDateParts, getEasternDateString, getEasternTimestampForFilename, formatEasternDateTime } = require('../utils/datetime');

function getAuditUser(req) {
  return req.session?.user?.username || req.session?.user?.displayName || null;
}

function normalizeDateInput(val) {
  if (!val) return null;
  const datePart = String(val).trim().split('T')[0];
  return /^\d{4}-\d{2}-\d{2}$/.test(datePart) ? datePart : null;
}

function computeAgeFromDateStr(dateStr) {
  const normalized = normalizeDateInput(dateStr);
  if (!normalized) return null;
  const [year, month, day] = normalized.split('-').map(Number);
  const today = getEasternDateParts();
  let age = today.year - year;
  const mDiff = today.month - month;
  if (mDiff < 0 || (mDiff === 0 && today.day < day)) {
    age--;
  }
  return age >= 0 ? age : null;
}

let householdClientColPromise = null;

async function getHouseholdClientColumn() {
  if (!householdClientColPromise) {
    householdClientColPromise = db.execute(`
      SELECT column_name
      FROM user_tab_columns
      WHERE table_name = 'HOUSEHOLD_MEMBERS'
        AND column_name IN ('CLIENT_NUMBER', 'CLIIENT_NUMBER')
    `).then(res => {
      const cols = res.rows.map(r => r.COLUMN_NAME);
      if (cols.includes('CLIENT_NUMBER')) return 'CLIENT_NUMBER';
      if (cols.includes('CLIIENT_NUMBER')) return 'CLIIENT_NUMBER';
      return 'CLIENT_NUMBER';
    }).catch(() => {
      householdClientColPromise = null;
      return 'CLIIENT_NUMBER';
    });
  }
  return householdClientColPromise;
}

async function insertHouseholdMembers(conn, clientNum, household, auditUser, hhClientCol) {
  const clientCol = hhClientCol || await getHouseholdClientColumn();
  for (let i = 0; i < household.length; i++) {
    const m = household[i];
    const birthday = normalizeDateInput(m.BIRTHDAY);
    const calculatedAge = computeAgeFromDateStr(birthday);
    const fallbackAge = (m.AGE !== undefined && m.AGE !== null && m.AGE !== '') ? Number(m.AGE) : null;
    const age = calculatedAge !== null ? calculatedAge : (Number.isFinite(fallbackAge) ? fallbackAge : null);

    await conn.execute(`
      INSERT INTO household_members (
        ${clientCol}, sequence, first_name, middle_name, last_name, birthday, age, sex, race_code, veteran, active_military,
        created_by, created_at, modified_by, modified_at
      ) VALUES (
        :client_number, :sequence, :first_name, :middle_name, :last_name, TO_DATE(:birthday, 'YYYY-MM-DD'), :age, :sex, :race_code, :veteran, :active_military,
        :created_by, SYSTIMESTAMP, :modified_by, SYSTIMESTAMP
      )
    `, {
      client_number: clientNum,
      sequence: i + 1,
      first_name: m.FIRST_NAME || null,
      middle_name: m.MIDDLE_NAME || null,
      last_name: m.LAST_NAME || null,
      birthday,
      age,
      sex: m.SEX || null,
      race_code: Number(m.RACE_CODE || 10),
      veteran: m.VETERAN || 'N',
      active_military: m.ACTIVE_MILITARY || 'N',
      created_by: auditUser,
      modified_by: auditUser
    });
  }
}

const MILK_FUND_CATEGORY = 'randy davis milk fund';

function isMilkFundCategory(categoryName) {
  return String(categoryName || '').trim().toLowerCase() === MILK_FUND_CATEGORY;
}

async function hasHouseholdMemberUnder18(clientId, referenceDateStr) {
  const hhClientCol = await getHouseholdClientColumn();
  const refDate = normalizeDateInput(referenceDateStr) || getEasternDateString();

  const result = await db.execute(`
    SELECT 1 AS has_minor
    FROM DUAL
    WHERE EXISTS (
      SELECT 1
      FROM household_members h
      WHERE h.${hhClientCol} = :client_id
        AND (
          (
            h.birthday IS NOT NULL
            AND h.birthday <= TO_DATE(:ref_date, 'YYYY-MM-DD')
            AND TRUNC(MONTHS_BETWEEN(TO_DATE(:ref_date, 'YYYY-MM-DD'), h.birthday) / 12) < 18
          )
          OR (
            h.birthday IS NULL
            AND h.age IS NOT NULL
            AND h.age >= 0
            AND h.age < 18
          )
        )
    )
    OR EXISTS (
      SELECT 1
      FROM clients c
      WHERE c.client_number = :client_id
        AND c.birthday IS NOT NULL
        AND c.birthday <= TO_DATE(:ref_date, 'YYYY-MM-DD')
        AND TRUNC(MONTHS_BETWEEN(TO_DATE(:ref_date, 'YYYY-MM-DD'), c.birthday) / 12) < 18
    )
  `, {
    client_id: Number(clientId),
    ref_date: refDate
  });

  return result.rows.length > 0;
}

const TABLES = [
  'ASSISTANCE_TYPES',
  'RACES',
  'CLIENTS',
  'HOUSEHOLD_MEMBERS',
  'ITEM_CATEGORY',
  'ITEMS',
  'ASSISTANCE_PROVIDED',
  'DISTRIBUTIONS',
  'CLIENT_QUEUE',
  'STATUS_SCREEN_TOKENS'
];

router.get('/db/export/:format', requireAuth, requireGroup('Database_Administrator'), async (req, res) => {
  const { format } = req.params;
  const schema = config.current.dbUser;
  const timestamp = getEasternTimestampForFilename();

  if (format === 'xlsx') {
    const workbook = new ExcelJS.Workbook();
    for (const table of TABLES) {
      const result = await db.execute(`SELECT * FROM ${table}`);
      const sheet = workbook.addWorksheet(table);
      if (result.metaData) {
        sheet.columns = result.metaData.map(col => ({ header: col.name, key: col.name, width: 20 }));
        sheet.addRows(result.rows);
      }
    }
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${schema}_backup_${timestamp}.xlsx"`);
    await workbook.xlsx.write(res);
    return res.end();
  }

  if (format === 'csv') {
    let combinedCsv = '';
    for (const table of TABLES) {
      const result = await db.execute(`SELECT * FROM ${table}`);
      combinedCsv += `=== TABLE: ${table} ===\n`;
      if (result.metaData && result.rows.length > 0) {
        const headers = result.metaData.map(m => m.name);
        combinedCsv += headers.join(',') + '\n';
        for (const row of result.rows) {
          combinedCsv += headers.map(h => JSON.stringify(row[h] ?? '')).join(',') + '\n';
        }
      }
      combinedCsv += '\n';
    }
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="${schema}_all_tables_${timestamp}.csv"`);
    return res.send(combinedCsv);
  }

  if (format === 'dmp') {
    if (!/^[A-Z0-9_]+$/i.test(String(schema || ''))) {
      return res.status(500).json({ error: 'Invalid database schema configuration.' });
    }
    const dumpFileName = `${schema}_${timestamp}.dmp`;
    const dirName = process.env.OCI_DUMP_DIRECTORY || 'DATA_PUMP_DIR';
    const conn = await db.getConnection();
    try {
      await conn.execute(`
        DECLARE
          h1 NUMBER;
        BEGIN
          h1 := DBMS_DATAPUMP.OPEN(operation => 'EXPORT', job_mode => 'SCHEMA', job_name => 'EXP_${Date.now()}');
          DBMS_DATAPUMP.ADD_FILE(handle => h1, filename => :dumpfile, directory => :dir, filetype => DBMS_DATAPUMP.KU$_FILE_TYPE_DUMP_FILE);
          DBMS_DATAPUMP.METADATA_FILTER(handle => h1, name => 'SCHEMA_EXPR', value => 'IN (''${schema}'')');
          DBMS_DATAPUMP.START_JOB(handle => h1);
          DBMS_DATAPUMP.WAIT_FOR_JOB(handle => h1, job_state => :state);
        END;
      `, {
        dumpfile: dumpFileName,
        dir: dirName,
        state: { dir: oracledb.BIND_OUT, type: oracledb.STRING, maxSize: 100 }
      });

      const lobRes = await conn.execute(`
        DECLARE
          v_bfile BFILE := BFILENAME(:dir, :dumpfile);
          v_blob  BLOB;
        BEGIN
          DBMS_LOB.CREATETEMPORARY(v_blob, TRUE);
          DBMS_LOB.FILEOPEN(v_bfile, DBMS_LOB.FILE_READONLY);
          DBMS_LOB.LOADFROMFILE(v_blob, v_bfile, DBMS_LOB.GETLENGTH(v_bfile));
          DBMS_LOB.FILECLOSE(v_bfile);
          :out_blob := v_blob;
        END;
      `, {
        dir: dirName,
        dumpfile: dumpFileName,
        out_blob: { dir: oracledb.BIND_OUT, type: oracledb.BUFFER, maxSize: 1024 * 1024 * 50 }
      });

      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Disposition', `attachment; filename="${dumpFileName}"`);
      return res.send(lobRes.outBinds.out_blob);
    } finally {
      await conn.close();
    }
  }

  res.status(400).json({ error: 'Unsupported export format' });
});

router.get('/clients', requireAuth, requireGroup('Client_List', 'Client_List_Administrator', 'Assistance_Provided', 'Distributor', 'Checkin_Clients'), async (req, res) => {
  try {
    const isAdmin = req.session.user.groups.includes('Client_List_Administrator');
    const activeOnly = String(req.query.activeOnly || '').toLowerCase() === 'true' || req.query.activeOnly === '1';
    const whereClause = activeOnly
      ? `WHERE NVL(banned, 'N') = 'N' AND NVL(deceased, 'N') = 'N'`
      : '';
    const sql = isAdmin
      ? `SELECT * FROM clients ${whereClause} ORDER BY last_name ASC, first_name ASC`
      : `SELECT client_number, first_name, last_name FROM clients ${whereClause} ORDER BY last_name ASC, first_name ASC`;

    const result = await db.execute(sql);
    res.json(result.rows);
  } catch (err) {
    console.error('[GET /api/clients Error]', err);
    res.status(500).json({ error: 'An internal server error occurred.' });
  }
});

router.get('/clients/:id', requireAuth, requireGroup('Client_List', 'Client_List_Administrator'), async (req, res) => {
  try {
    const isAdmin = req.session.user.groups.includes('Client_List_Administrator');
    const clientNumber = Number(req.params.id);

    if (!isAdmin) {
      const basic = await db.execute(
        `SELECT client_number, first_name, last_name FROM clients WHERE client_number = :id`,
        { id: clientNumber }
      );
      if (!basic.rows[0]) {
        return res.status(404).json({ error: 'Client not found.' });
      }
      return res.json({
        client: basic.rows[0],
        household: [],
        sensitiveRedacted: true
      });
    }

    const hhClientCol = await getHouseholdClientColumn();
    const clientRes = await db.execute(`
      SELECT
        c.*,
        TO_CHAR(c.birthday, 'YYYY-MM-DD') AS birthday_str,
        TO_CHAR(c.photo_release_date, 'YYYY-MM-DD') AS photo_release_date_str,
        TO_CHAR(c.usda_qualified_date, 'YYYY-MM-DD') AS usda_qualified_date_str,
        TO_CHAR(c.new_usda_date, 'YYYY-MM-DD') AS new_usda_date_str,
        CASE
          WHEN c.birthday IS NOT NULL AND c.birthday <= TRUNC(SYSDATE) THEN TRUNC(MONTHS_BETWEEN(TRUNC(SYSDATE), c.birthday) / 12)
          ELSE NULL
        END AS calculated_age
      FROM clients c
      WHERE c.client_number = :id
    `, { id: clientNumber });

    if (!clientRes.rows[0]) {
      return res.status(404).json({ error: 'Client not found.' });
    }

    const hhClientAlias = hhClientCol === 'CLIENT_NUMBER' ? '' : `h.${hhClientCol} AS client_number,`;
    const hhRes = await db.execute(`
      SELECT
        h.*,
        ${hhClientAlias}
        TO_CHAR(h.birthday, 'YYYY-MM-DD') AS birthday_str,
        CASE
          WHEN h.birthday IS NOT NULL AND h.birthday <= TRUNC(SYSDATE) THEN TRUNC(MONTHS_BETWEEN(TRUNC(SYSDATE), h.birthday) / 12)
          ELSE h.age
        END AS calculated_age,
        r.race
      FROM household_members h
      LEFT JOIN races r ON h.race_code = r.race_code
      WHERE h.${hhClientCol} = :id
      ORDER BY h.sequence
    `, { id: clientNumber });

    res.json({
      client: clientRes.rows[0],
      household: hhRes.rows,
      sensitiveRedacted: false
    });
  } catch (err) {
    console.error('[GET /api/clients/:id Error]', err);
    res.status(500).json({ error: 'An internal server error occurred.' });
  }
});

router.post('/clients', requireAuth, requireGroup('Client_List_Administrator'), async (req, res) => {
  const { client, household = [] } = req.body;
  const auditUser = getAuditUser(req);
  const hhClientCol = await getHouseholdClientColumn();
  const conn = await db.getConnection();
  try {
    let clientNum = client.CLIENT_NUMBER;
    if (!clientNum) {
      const maxRes = await conn.execute(`SELECT NVL(MAX(client_number), 1000) + 1 AS next_id FROM clients`);
      clientNum = maxRes.rows[0].NEXT_ID;
    }

    const phoneDigits = client.PHONE_NUMBER ? String(client.PHONE_NUMBER).replace(/\D/g, '') : '';
    const incomeVal = (client.HOUSEHOLD_INCOME !== undefined && client.HOUSEHOLD_INCOME !== null && client.HOUSEHOLD_INCOME !== '')
      ? Number(client.HOUSEHOLD_INCOME)
      : null;

    await conn.execute(`
      INSERT INTO clients (
        client_number, first_name, middle_name, last_name, birthday, address_line1, address_line2,
        city, state, zip_code, county, household_income, phone_number, email_address, photo_release_date,
        usda_qualified_date, new_usda_date, notes, banned, deceased,
        created_by, created_at, modified_by, modified_at
      ) VALUES (
        :client_number, :first_name, :middle_name, :last_name, TO_DATE(:birthday, 'YYYY-MM-DD'), :address_line1, :address_line2,
        :city, :state, :zip_code, :county, :household_income, :phone_number, :email_address,
        TO_DATE(:photo_release_date, 'YYYY-MM-DD'),
        TO_DATE(:usda_qualified_date, 'YYYY-MM-DD'), TO_DATE(:new_usda_date, 'YYYY-MM-DD'),
        :notes, :banned, :deceased,
        :created_by, SYSTIMESTAMP, :modified_by, SYSTIMESTAMP
      )
    `, {
      client_number: clientNum,
      first_name: client.FIRST_NAME || null,
      middle_name: client.MIDDLE_NAME || null,
      last_name: client.LAST_NAME || null,
      birthday: normalizeDateInput(client.BIRTHDAY),
      address_line1: client.ADDRESS_LINE1 || null,
      address_line2: client.ADDRESS_LINE2 || null,
      city: client.CITY || null,
      state: client.STATE || null,
      zip_code: client.ZIP_CODE || null,
      county: client.COUNTY || null,
      household_income: Number.isFinite(incomeVal) ? incomeVal : null,
      phone_number: phoneDigits ? Number(phoneDigits) : null,
      email_address: client.EMAIL_ADDRESS || null,
      photo_release_date: normalizeDateInput(client.PHOTO_RELEASE_DATE),
      usda_qualified_date: normalizeDateInput(client.USDA_QUALIFIED_DATE),
      new_usda_date: normalizeDateInput(client.NEW_USDA_DATE),
      notes: client.NOTES ? String(client.NOTES).slice(0, 2000) : null,
      banned: client.BANNED === 'Y' ? 'Y' : 'N',
      deceased: client.DECEASED === 'Y' ? 'Y' : 'N',
      created_by: auditUser,
      modified_by: auditUser
    });

    await insertHouseholdMembers(conn, clientNum, household, auditUser, hhClientCol);

    await conn.commit();
    res.json({ success: true, client_number: clientNum });
  } catch (err) {
    try { await conn.rollback(); } catch (_) {}
    console.error('[POST /api/clients Error]', err);
    res.status(500).json({ error: 'An internal server error occurred.' });
  } finally {
    await conn.close();
  }
});

router.put('/clients/:id', requireAuth, requireGroup('Client_List_Administrator'), async (req, res) => {
  const clientNum = Number(req.params.id);
  const { client, household = [] } = req.body;
  const auditUser = getAuditUser(req);
  const hhClientCol = await getHouseholdClientColumn();
  const conn = await db.getConnection();
  try {
    const phoneDigits = client.PHONE_NUMBER ? String(client.PHONE_NUMBER).replace(/\D/g, '') : '';
    const incomeVal = (client.HOUSEHOLD_INCOME !== undefined && client.HOUSEHOLD_INCOME !== null && client.HOUSEHOLD_INCOME !== '')
      ? Number(client.HOUSEHOLD_INCOME)
      : null;

    await conn.execute(`
      UPDATE clients SET
        first_name = :first_name,
        middle_name = :middle_name,
        last_name = :last_name,
        birthday = TO_DATE(:birthday, 'YYYY-MM-DD'),
        address_line1 = :address_line1,
        address_line2 = :address_line2,
        city = :city,
        state = :state,
        zip_code = :zip_code,
        county = :county,
        household_income = :household_income,
        phone_number = :phone_number,
        email_address = :email_address,
        photo_release_date = TO_DATE(:photo_release_date, 'YYYY-MM-DD'),
        usda_qualified_date = TO_DATE(:usda_qualified_date, 'YYYY-MM-DD'),
        new_usda_date = TO_DATE(:new_usda_date, 'YYYY-MM-DD'),
        notes = :notes,
        banned = :banned,
        deceased = :deceased,
        modified_by = :modified_by,
        modified_at = SYSTIMESTAMP
      WHERE client_number = :client_number
    `, {
      client_number: clientNum,
      first_name: client.FIRST_NAME || null,
      middle_name: client.MIDDLE_NAME || null,
      last_name: client.LAST_NAME || null,
      birthday: normalizeDateInput(client.BIRTHDAY),
      address_line1: client.ADDRESS_LINE1 || null,
      address_line2: client.ADDRESS_LINE2 || null,
      city: client.CITY || null,
      state: client.STATE || null,
      zip_code: client.ZIP_CODE || null,
      county: client.COUNTY || null,
      household_income: Number.isFinite(incomeVal) ? incomeVal : null,
      phone_number: phoneDigits ? Number(phoneDigits) : null,
      email_address: client.EMAIL_ADDRESS || null,
      photo_release_date: normalizeDateInput(client.PHOTO_RELEASE_DATE),
      usda_qualified_date: normalizeDateInput(client.USDA_QUALIFIED_DATE),
      new_usda_date: normalizeDateInput(client.NEW_USDA_DATE),
      notes: client.NOTES ? String(client.NOTES).slice(0, 2000) : null,
      banned: client.BANNED === 'Y' ? 'Y' : 'N',
      deceased: client.DECEASED === 'Y' ? 'Y' : 'N',
      modified_by: auditUser
    });

    await conn.execute(`DELETE FROM household_members WHERE ${hhClientCol} = :id`, { id: clientNum });

    await insertHouseholdMembers(conn, clientNum, household, auditUser, hhClientCol);

    await conn.commit();
    res.json({ success: true });
  } catch (err) {
    try { await conn.rollback(); } catch (_) {}
    console.error('[PUT /api/clients/:id Error]', err);
    res.status(500).json({ error: 'An internal server error occurred.' });
  } finally {
    await conn.close();
  }
});

router.delete('/clients/:id', requireAuth, requireGroup('Client_List_Administrator'), async (req, res) => {
  try {
    await db.execute(`DELETE FROM clients WHERE client_number = :id`, { id: Number(req.params.id) });
    res.json({ success: true });
  } catch (err) {
    if (err.errorNum === 2292) {
      return res.status(409).json({ error: 'Cannot delete this client because distribution records exist for them.' });
    }
    console.error('[DELETE /api/clients/:id Error]', err);
    res.status(500).json({ error: 'An internal server error occurred.' });
  }
});

router.get('/assistance/:clientId', requireAuth, requireGroup('Assistance_Provided'), async (req, res) => {
  try {
    const result = await db.execute(`
      SELECT
        ap.client_number,
        TO_CHAR(ap.assistance_date, 'YYYY-MM-DD') AS assistance_date,
        ap.assistance_code,
        at.assistance,
        ap.additional_assistance,
        ap.paper_ticket
      FROM assistance_provided ap
      JOIN assistance_types at ON ap.assistance_code = at.assistance_code
      WHERE ap.client_number = :id
      ORDER BY ap.assistance_date DESC, ap.assistance_code ASC
    `, { id: Number(req.params.clientId) });
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: 'An internal server error occurred.' });
  }
});

router.post('/assistance', requireAuth, requireGroup('Assistance_Provided'), async (req, res) => {
  const conn = await db.getConnection();
  try {
    const { client_number, assistance_date, assistance_code, additional_assistance, paper_ticket } = req.body;
    const auditUser = getAuditUser(req);
    const ticketNum = queueService.parsePaperTicket(paper_ticket);
    const cleared = await queueService.clearDuplicatePaperTickets(conn, assistance_date, ticketNum, auditUser);
    await conn.execute(`
      INSERT INTO assistance_provided (
        client_number, assistance_date, assistance_code, additional_assistance, paper_ticket,
        created_by, created_at, modified_by, modified_at
      )
      VALUES (
        :client_number, TO_DATE(:assistance_date, 'YYYY-MM-DD'), :assistance_code, :additional_assistance, :paper_ticket,
        :created_by, SYSTIMESTAMP, :modified_by, SYSTIMESTAMP
      )
    `, {
      client_number: Number(client_number),
      assistance_date,
      assistance_code: Number(assistance_code),
      additional_assistance: additional_assistance || null,
      paper_ticket: ticketNum,
      created_by: auditUser,
      modified_by: auditUser
    });
    await conn.commit();
    await queueService.reloadQueueIfLoaded(assistance_date);
    res.json({ success: true, paper_ticket: ticketNum, cleared });
  } catch (err) {
    try { await conn.rollback(); } catch (_) {}
    if (err.statusCode) {
      return res.status(err.statusCode).json({ error: err.message });
    }
    if (err.errorNum === 1) {
      return res.status(409).json({
        error: 'This assistance record already exists for this date (or the database primary key on ASSISTANCE_PROVIDED needs to include ASSISTANCE_CODE).'
      });
    }
    res.status(500).json({ error: 'An internal server error occurred.' });
  } finally {
    await conn.close();
  }
});

router.put('/assistance', requireAuth, requireGroup('Assistance_Provided'), async (req, res) => {
  const conn = await db.getConnection();
  try {
    const {
      client_number,
      original_date,
      original_code,
      assistance_date,
      assistance_code,
      additional_assistance,
      paper_ticket
    } = req.body;
    const auditUser = getAuditUser(req);
    const ticketNum = queueService.parsePaperTicket(paper_ticket);
    const cleared = await queueService.clearDuplicatePaperTickets(conn, assistance_date, ticketNum, auditUser, {
      client_number: Number(client_number),
      assistance_code: original_code !== undefined && original_code !== null && original_code !== '' ? Number(original_code) : Number(assistance_code),
      original_date
    });
    const binds = {
      client_number: Number(client_number),
      original_date,
      assistance_date,
      assistance_code: Number(assistance_code),
      additional_assistance: additional_assistance || null,
      paper_ticket: ticketNum,
      modified_by: auditUser
    };
    let whereSql = `
      WHERE client_number = :client_number
        AND TRUNC(assistance_date) = TO_DATE(:original_date, 'YYYY-MM-DD')
    `;
    if (original_code !== undefined && original_code !== null && original_code !== '') {
      whereSql += ` AND assistance_code = :original_code`;
      binds.original_code = Number(original_code);
    }
    await conn.execute(`
      UPDATE assistance_provided
      SET assistance_date = TO_DATE(:assistance_date, 'YYYY-MM-DD'),
          assistance_code = :assistance_code,
          additional_assistance = :additional_assistance,
          paper_ticket = :paper_ticket,
          modified_by = :modified_by,
          modified_at = SYSTIMESTAMP
      ${whereSql}
    `, binds);
    await conn.commit();
    await queueService.reloadQueueIfLoaded(original_date);
    if (assistance_date && assistance_date !== original_date) {
      await queueService.reloadQueueIfLoaded(assistance_date);
    }
    res.json({ success: true, paper_ticket: ticketNum, cleared });
  } catch (err) {
    try { await conn.rollback(); } catch (_) {}
    if (err.statusCode) {
      return res.status(err.statusCode).json({ error: err.message });
    }
    res.status(500).json({ error: 'An internal server error occurred.' });
  } finally {
    await conn.close();
  }
});

router.delete('/assistance', requireAuth, requireGroup('Assistance_Provided'), async (req, res) => {
  try {
    const client_number = req.query.client_number ?? req.body?.client_number;
    const assistance_date = req.query.assistance_date ?? req.body?.assistance_date;
    const assistance_code = req.query.assistance_code ?? req.body?.assistance_code;

    if (!client_number || !assistance_date) {
      return res.status(400).json({ error: 'client_number and assistance_date are required' });
    }

    const binds = {
      client_number: Number(client_number),
      assistance_date
    };
    let whereSql = `
      WHERE client_number = :client_number
        AND TRUNC(assistance_date) = TO_DATE(:assistance_date, 'YYYY-MM-DD')
    `;
    if (assistance_code !== undefined && assistance_code !== null && assistance_code !== '') {
      whereSql += ` AND assistance_code = :assistance_code`;
      binds.assistance_code = Number(assistance_code);
    }

    const result = await db.execute(`DELETE FROM assistance_provided ${whereSql}`, binds);
    await queueService.reloadQueueIfLoaded(assistance_date);
    res.json({ success: true, rowsAffected: result.rowsAffected });
  } catch (err) {
    res.status(500).json({ error: 'An internal server error occurred.' });
  }
});

router.get('/distributions', requireAuth, requireGroup('Distributor'), async (req, res) => {
  try {
    const dateStr = req.query.date || getEasternDateString();
    const result = await db.execute(`
      SELECT
        d.client_number,
        d.item_code,
        TO_CHAR(d.distribution_date, 'YYYY-MM-DD') AS distribution_date,
        i.item,
        i.sequence,
        i.shelf,
        i.item_category_code,
        ic.item_category,
        ic.sequence AS category_sequence
      FROM distributions d
      JOIN items i ON d.item_code = i.item_code
      LEFT JOIN item_category ic ON i.item_category_code = ic.item_category_code
      WHERE TRUNC(d.distribution_date) = TO_DATE(:dist_date, 'YYYY-MM-DD')
      ORDER BY d.client_number ASC, NVL(ic.sequence, 99999) ASC, LOWER(NVL(ic.item_category, '')) ASC, LOWER(i.item) ASC, i.item ASC
    `, {
      dist_date: dateStr
    });
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: 'An internal server error occurred.' });
  }
});

router.get('/distributions/:clientId', requireAuth, requireGroup('Distributor'), async (req, res) => {
  try {
    const clientId = Number(req.params.clientId);
    if (!Number.isFinite(clientId)) {
      return res.status(400).json({ error: 'Invalid client ID.' });
    }
    const dateStr = normalizeDateInput(req.query.date) || getEasternDateString();
    const [result, hasMinorInHousehold] = await Promise.all([
      db.execute(`
        SELECT
          i.item_code,
          i.item,
          i.sequence,
          i.shelf,
          i.item_category_code,
          ic.item_category,
          ic.sequence AS category_sequence,
          CASE
            WHEN EXISTS (
              SELECT 1
              FROM distributions d
              WHERE d.item_code = i.item_code
                AND d.client_number = :client_id
                AND TRUNC(d.distribution_date) = TO_DATE(:dist_date, 'YYYY-MM-DD')
            ) THEN 1
            ELSE 0
          END AS checked
        FROM items i
        LEFT JOIN item_category ic ON i.item_category_code = ic.item_category_code
        WHERE i.available = '1'
        ORDER BY NVL(ic.sequence, 99999) ASC, LOWER(NVL(ic.item_category, '')) ASC, LOWER(i.item) ASC, i.item ASC
      `, {
        client_id: clientId,
        dist_date: dateStr
      }),
      hasHouseholdMemberUnder18(clientId, dateStr)
    ]);

    const rows = hasMinorInHousehold
      ? result.rows
      : result.rows.filter(row => !isMilkFundCategory(row.ITEM_CATEGORY));

    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: 'An internal server error occurred.' });
  }
});

router.post('/distributions/toggle', requireAuth, requireGroup('Distributor'), async (req, res) => {
  const { client_number, item_code, distribution_date, checked } = req.body;
  const clientNum = Number(client_number);
  const itemCode = Number(item_code);
  const distDate = normalizeDateInput(distribution_date);

  if (!Number.isFinite(clientNum) || !Number.isFinite(itemCode) || !distDate) {
    return res.status(400).json({ error: 'Invalid client number, item code, or distribution date.' });
  }

  if (checked) {
    const auditUser = getAuditUser(req);
    const conn = await db.getConnection();
    try {
      await conn.execute(`
        MERGE INTO distributions d
        USING DUAL
        ON (d.client_number = :client_number AND d.item_code = :item_code AND TRUNC(d.distribution_date) = TO_DATE(:distribution_date, 'YYYY-MM-DD'))
        WHEN NOT MATCHED THEN
          INSERT (
            client_number, item_code, distribution_date,
            created_by, created_at, modified_by, modified_at
          )
          VALUES (
            :client_number, :item_code, TO_DATE(:distribution_date, 'YYYY-MM-DD'),
            :created_by, SYSTIMESTAMP, :modified_by, SYSTIMESTAMP
          )
      `, {
        client_number: clientNum,
        item_code: itemCode,
        distribution_date: distDate,
        created_by: auditUser,
        modified_by: auditUser
      });

      // Ensure a Food assistance record (assistance_code = 10) exists for this client and date
      await conn.execute(`
        MERGE INTO assistance_provided ap
        USING DUAL
        ON (
          ap.client_number = :client_number
          AND TRUNC(ap.assistance_date) = TO_DATE(:distribution_date, 'YYYY-MM-DD')
          AND ap.assistance_code = 10
        )
        WHEN NOT MATCHED THEN
          INSERT (
            client_number, assistance_date, assistance_code, additional_assistance,
            created_by, created_at, modified_by, modified_at
          )
          VALUES (
            :client_number, TO_DATE(:distribution_date, 'YYYY-MM-DD'), 10, NULL,
            :created_by, SYSTIMESTAMP, :modified_by, SYSTIMESTAMP
          )
      `, {
        client_number: clientNum,
        distribution_date: distDate,
        created_by: auditUser,
        modified_by: auditUser
      });

      await conn.commit();
      res.json({ success: true });
    } catch (err) {
      try { await conn.rollback(); } catch (_) {}
      console.error('[POST /api/distributions/toggle Error]', err);
      res.status(500).json({ error: 'An internal server error occurred.' });
    } finally {
      await conn.close();
    }
    return;
  }

  try {
    await db.execute(`
      DELETE FROM distributions
      WHERE client_number = :client_number
        AND item_code = :item_code
        AND TRUNC(distribution_date) = TO_DATE(:distribution_date, 'YYYY-MM-DD')
    `, {
      client_number: clientNum,
      item_code: itemCode,
      distribution_date: distDate
    });
    res.json({ success: true });
  } catch (err) {
    console.error('[POST /api/distributions/toggle Error]', err);
    res.status(500).json({ error: 'An internal server error occurred.' });
  }
});

router.get('/item-categories', requireAuth, requireGroup('Items'), async (req, res) => {
  try {
    const result = await db.execute(`
      SELECT item_category_code, item_category, sequence
      FROM item_category
      ORDER BY sequence ASC, LOWER(item_category) ASC, item_category_code ASC
    `);
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: 'An internal server error occurred.' });
  }
});

router.post('/item-categories', requireAuth, requireGroup('Items'), async (req, res) => {
  try {
    const { item_category_code, item_category, sequence } = req.body;
    const categoryName = String(item_category || '').trim();
    if (!categoryName) {
      return res.status(400).json({ error: 'Category name is required.' });
    }
    const seqNum = Number(sequence);
    if (!Number.isFinite(seqNum)) {
      return res.status(400).json({ error: 'Sequence must be a valid number.' });
    }

    const auditUser = getAuditUser(req);
    let code = item_category_code;
    if (!code) {
      const maxRes = await db.execute(`SELECT NVL(MAX(item_category_code), 0) + 10 AS next_code FROM item_category`);
      code = maxRes.rows[0].NEXT_CODE;
    }

    await db.execute(`
      INSERT INTO item_category (
        item_category_code, item_category, sequence,
        created_by, created_at, modified_by, modified_at
      )
      VALUES (
        :item_category_code, :item_category, :sequence,
        :created_by, SYSTIMESTAMP, :modified_by, SYSTIMESTAMP
      )
    `, {
      item_category_code: Number(code),
      item_category: categoryName,
      sequence: seqNum,
      created_by: auditUser,
      modified_by: auditUser
    });
    res.json({ success: true, item_category_code: Number(code) });
  } catch (err) {
    if (err.errorNum === 1) {
      return res.status(409).json({ error: 'An item category with that name or code already exists.' });
    }
    res.status(500).json({ error: 'An internal server error occurred.' });
  }
});

router.put('/item-categories/:code', requireAuth, requireGroup('Items'), async (req, res) => {
  try {
    const { item_category, sequence } = req.body;
    const categoryName = String(item_category || '').trim();
    if (!categoryName) {
      return res.status(400).json({ error: 'Category name is required.' });
    }
    const seqNum = Number(sequence);
    if (!Number.isFinite(seqNum)) {
      return res.status(400).json({ error: 'Sequence must be a valid number.' });
    }

    const result = await db.execute(`
      UPDATE item_category
      SET item_category = :item_category,
          sequence = :sequence,
          modified_by = :modified_by,
          modified_at = SYSTIMESTAMP
      WHERE item_category_code = :code
    `, {
      code: Number(req.params.code),
      item_category: categoryName,
      sequence: seqNum,
      modified_by: getAuditUser(req)
    });
    if (result.rowsAffected === 0) {
      return res.status(404).json({ error: 'Item category not found.' });
    }
    res.json({ success: true });
  } catch (err) {
    if (err.errorNum === 1) {
      return res.status(409).json({ error: 'An item category with that name already exists.' });
    }
    res.status(500).json({ error: 'An internal server error occurred.' });
  }
});

router.delete('/item-categories/:code', requireAuth, requireGroup('Items'), async (req, res) => {
  try {
    const result = await db.execute(
      `DELETE FROM item_category WHERE item_category_code = :code`,
      { code: Number(req.params.code) }
    );
    if (result.rowsAffected === 0) {
      return res.status(404).json({ error: 'Item category not found.' });
    }
    res.json({ success: true });
  } catch (err) {
    if (err.errorNum === 2292) {
      return res.status(409).json({ error: 'Cannot delete this category because one or more items are assigned to it.' });
    }
    res.status(500).json({ error: 'An internal server error occurred.' });
  }
});

router.get('/items', requireAuth, requireGroup('Items'), async (req, res) => {
  try {
    const result = await db.execute(`
      SELECT
        i.item_code,
        i.item,
        i.sequence,
        i.shelf,
        i.available,
        i.item_category_code,
        ic.item_category,
        ic.sequence AS category_sequence
      FROM items i
      LEFT JOIN item_category ic ON i.item_category_code = ic.item_category_code
      ORDER BY i.sequence ASC, i.item_code ASC
    `);
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: 'An internal server error occurred.' });
  }
});

router.post('/items', requireAuth, requireGroup('Items'), async (req, res) => {
  try {
    const { item_code, item, sequence, available, item_category_code } = req.body;
    const seq = Number(sequence || 0);
    const auditUser = getAuditUser(req);
    let code = item_code;
    if (!code) {
      const maxRes = await db.execute(`SELECT NVL(MAX(item_code), 0) + 10 AS next_code FROM items`);
      code = maxRes.rows[0].NEXT_CODE;
    }
    await db.execute(`
      INSERT INTO items (
        item_code, item, sequence, shelf, available, item_category_code,
        created_by, created_at, modified_by, modified_at
      )
      VALUES (
        :item_code, :item, :sequence, :shelf, :available, :item_category_code,
        :created_by, SYSTIMESTAMP, :modified_by, SYSTIMESTAMP
      )
    `, {
      item_code: Number(code),
      item,
      sequence: seq,
      shelf: seq,
      available: available ? '1' : '0',
      item_category_code: item_category_code ? Number(item_category_code) : 10,
      created_by: auditUser,
      modified_by: auditUser
    });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'An internal server error occurred.' });
  }
});

router.put('/items/:code', requireAuth, requireGroup('Items'), async (req, res) => {
  try {
    const { item, sequence, shelf, available, item_category_code } = req.body;
    await db.execute(`
      UPDATE items
      SET item = :item,
          sequence = :sequence,
          shelf = NVL(:shelf, shelf),
          available = :available,
          item_category_code = NVL(:item_category_code, item_category_code),
          modified_by = :modified_by,
          modified_at = SYSTIMESTAMP
      WHERE item_code = :code
    `, {
      code: Number(req.params.code),
      item,
      sequence: Number(sequence),
      shelf: shelf !== undefined && shelf !== null && shelf !== '' ? Number(shelf) : null,
      available: available ? '1' : '0',
      item_category_code: item_category_code ? Number(item_category_code) : null,
      modified_by: getAuditUser(req)
    });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'An internal server error occurred.' });
  }
});

router.delete('/items/:code', requireAuth, requireGroup('Items'), async (req, res) => {
  await db.execute(`DELETE FROM items WHERE item_code = :code`, { code: Number(req.params.code) });
  res.json({ success: true });
});

router.get('/reports/export/:format', requireAuth, requireGroup('Reports'), async (req, res) => {
  const { format } = req.params;
  const result = await db.execute(`
    SELECT
      TO_CHAR(d.distribution_date, 'YYYY-MM-DD') AS dist_date,
      d.client_number,
      c.first_name || ' ' || c.last_name AS client_name,
      d.item_code,
      i.item
    FROM distributions d
    JOIN clients c ON d.client_number = c.client_number
    JOIN items i ON d.item_code = i.item_code
    WHERE d.distribution_date >= TRUNC(SYSDATE) - 28
    ORDER BY d.distribution_date DESC, c.last_name ASC, i.sequence ASC
  `);

  if (format === 'xlsx') {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('4-Week Distributions');
    sheet.columns = [
      { header: 'Distribution Date', key: 'DIST_DATE', width: 18 },
      { header: 'Client #', key: 'CLIENT_NUMBER', width: 12 },
      { header: 'Client Name', key: 'CLIENT_NAME', width: 28 },
      { header: 'Item Code', key: 'ITEM_CODE', width: 12 },
      { header: 'Item', key: 'ITEM', width: 30 }
    ];
    sheet.addRows(result.rows);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="distributions_last_4_weeks.xlsx"');
    await workbook.xlsx.write(res);
    return res.end();
  }

  if (format === 'pdf') {
    const doc = new PDFDocument({ margin: 40 });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'attachment; filename="distributions_last_4_weeks.pdf"');
    doc.pipe(res);

    doc.fontSize(18).text('From The Heart Pantry - 4-Week Distribution Report', { align: 'center' });
    doc.fontSize(10).text(`Generated: ${formatEasternDateTime()}`, { align: 'center' });
    doc.moveDown(1.5);

    doc.fontSize(10).font('Helvetica-Bold');
    doc.text('Date             Client #   Client Name                    Item');
    doc.moveTo(40, doc.y).lineTo(550, doc.y).stroke();
    doc.moveDown(0.5);

    doc.font('Helvetica').fontSize(9);
    for (const r of result.rows) {
      const line = `${String(r.DIST_DATE).padEnd(16)} ${String(r.CLIENT_NUMBER).padEnd(10)} ${String(r.CLIENT_NAME).slice(0, 28).padEnd(30)} ${String(r.ITEM).slice(0, 28)}`;
      doc.text(line);
    }

    doc.end();
    return;
  }

  res.status(400).json({ error: 'Invalid report format' });
});

function sendIdcsError(res, err, logLabel, fallback) {
  const status = err?.response?.status;
  const httpStatus = (status >= 400 && status < 600) ? status : 500;
  console.error(`[${logLabel} Error]`, err?.response?.data || err?.message || err);
  res.status(httpStatus).json({ error: idcsService.extractIdcsError(err, fallback) });
}

router.get('/users/groups', requireAuth, requireGroup('Manage_User'), async (req, res) => {
  try {
    const groups = await idcsService.listManagedGroups();
    res.json(groups);
  } catch (err) {
    sendIdcsError(res, err, 'GET /api/users/groups', 'Failed to load IDCS groups.');
  }
});

router.get('/users', requireAuth, requireGroup('Manage_User'), async (req, res) => {
  try {
    const users = await idcsService.listUsers();
    res.json(users);
  } catch (err) {
    sendIdcsError(res, err, 'GET /api/users', 'Failed to load IDCS users.');
  }
});

router.get('/users/:id', requireAuth, requireGroup('Manage_User'), async (req, res) => {
  try {
    const user = await idcsService.getUserById(req.params.id);
    if (!user) {
      return res.status(404).json({ error: 'User not found.' });
    }
    res.json(user);
  } catch (err) {
    sendIdcsError(res, err, 'GET /api/users/:id', 'Failed to load IDCS user.');
  }
});

router.post('/users', requireAuth, requireGroup('Manage_User'), async (req, res) => {
  try {
    const { userName, givenName, familyName, displayName, email, password, active, groupIds } = req.body || {};
    if (!String(userName || '').trim()) {
      return res.status(400).json({ error: 'Username is required.' });
    }
    if (!String(email || '').trim()) {
      return res.status(400).json({ error: 'Email address is required.' });
    }
    const created = await idcsService.createUser({
      userName,
      givenName,
      familyName,
      displayName,
      email,
      password: password || undefined,
      active: active !== false,
      groupIds: Array.isArray(groupIds) ? groupIds : []
    });
    res.status(201).json(created);
  } catch (err) {
    sendIdcsError(res, err, 'POST /api/users', 'Failed to create IDCS user.');
  }
});

router.put('/users/:id', requireAuth, requireGroup('Manage_User'), async (req, res) => {
  try {
    const { userName, givenName, familyName, displayName, email, password, active, groupIds } = req.body || {};
    if (userName !== undefined && !String(userName).trim()) {
      return res.status(400).json({ error: 'Username cannot be empty.' });
    }
    if (email !== undefined && !String(email).trim()) {
      return res.status(400).json({ error: 'Email address cannot be empty.' });
    }
    const updated = await idcsService.updateUser(req.params.id, {
      userName,
      givenName,
      familyName,
      displayName,
      email,
      password: password ? String(password) : undefined,
      active: active !== undefined ? Boolean(active) : undefined,
      groupIds: Array.isArray(groupIds) ? groupIds : undefined
    });
    res.json(updated);
  } catch (err) {
    sendIdcsError(res, err, 'PUT /api/users/:id', 'Failed to update IDCS user.');
  }
});

router.delete('/users/:id', requireAuth, requireGroup('Manage_User'), async (req, res) => {
  try {
    if (req.session.user?.id && String(req.session.user.id) === String(req.params.id)) {
      return res.status(400).json({ error: 'You cannot delete your own active user account.' });
    }
    await idcsService.deleteUser(req.params.id);
    res.json({ success: true });
  } catch (err) {
    sendIdcsError(res, err, 'DELETE /api/users/:id', 'Failed to delete IDCS user.');
  }
});

// --- Client Check-In, Queue & Status Screen Routes ---

const SCREEN_COOKIE_NAME = 'pantry_screen_id';

function parseCookieHeader(cookieHeader) {
  const cookies = {};
  if (!cookieHeader) return cookies;
  for (const part of String(cookieHeader).split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      cookies[key] = decodeURIComponent(val);
    } catch (_) {
      cookies[key] = val;
    }
  }
  return cookies;
}

function sendQueueError(res, err, logLabel, fallback) {
  const status = err?.statusCode || 500;
  console.error(`[${logLabel} Error]`, err?.message || err);
  res.status(status).json({ error: status >= 500 ? fallback : (err?.message || fallback) });
}

router.get('/queue', requireAuth, async (req, res) => {
  try {
    const state = await queueService.getQueueState(req.query.date);
    res.json(state);
  } catch (err) {
    sendQueueError(res, err, 'GET /api/queue', 'Failed to load queue state.');
  }
});

router.post('/queue/reload', requireAuth, requireGroup('Checkin_Clients', 'Distributor', 'Database_Administrator'), async (req, res) => {
  try {
    const state = await queueService.reloadQueue(req.body?.date || req.query.date);
    res.json({ success: true, ...state });
  } catch (err) {
    sendQueueError(res, err, 'POST /api/queue/reload', 'Failed to reload queue from database.');
  }
});

router.post('/checkin', requireAuth, requireGroup('Checkin_Clients'), async (req, res) => {
  try {
    const { client_number, queue_date } = req.body || {};
    const auditUser = getAuditUser(req);
    const result = await queueService.checkInClient(client_number, auditUser, queue_date);
    res.status(201).json(result);
  } catch (err) {
    sendQueueError(res, err, 'POST /api/checkin', 'Failed to check in client.');
  }
});

router.put('/checkin/:clientNumber/ticket', requireAuth, requireGroup('Checkin_Clients'), async (req, res) => {
  try {
    const { paper_ticket, queue_date } = req.body || {};
    const auditUser = getAuditUser(req);
    const result = await queueService.updatePaperTicket(req.params.clientNumber, paper_ticket, auditUser, queue_date);
    res.json(result);
  } catch (err) {
    sendQueueError(res, err, 'PUT /api/checkin/:clientNumber/ticket', 'Failed to update paper ticket.');
  }
});

router.delete('/checkin/:clientNumber', requireAuth, requireGroup('Checkin_Clients'), async (req, res) => {
  try {
    const auditUser = getAuditUser(req);
    const result = await queueService.removeWaitingClient(req.params.clientNumber, auditUser, req.query.date);
    res.json(result);
  } catch (err) {
    sendQueueError(res, err, 'DELETE /api/checkin/:clientNumber', 'Failed to remove client from waiting list.');
  }
});

router.post('/queue/serve/:clientNumber', requireAuth, requireGroup('Distributor'), async (req, res) => {
  try {
    const auditUser = getAuditUser(req);
    const dateStr = req.body?.queue_date || req.query.date;
    const result = await queueService.startServingClient(req.params.clientNumber, auditUser, dateStr);
    res.json(result);
  } catch (err) {
    sendQueueError(res, err, 'POST /api/queue/serve/:clientNumber', 'Failed to move client to now serving.');
  }
});

router.post('/queue/done/:clientNumber', requireAuth, requireGroup('Distributor'), async (req, res) => {
  try {
    const auditUser = getAuditUser(req);
    const dateStr = req.body?.queue_date || req.query.date;
    const result = await queueService.completeServingClient(req.params.clientNumber, auditUser, dateStr);
    res.json(result);
  } catch (err) {
    sendQueueError(res, err, 'POST /api/queue/done/:clientNumber', 'Failed to complete client distribution.');
  }
});

router.get('/status-screen/state', async (req, res) => {
  try {
    if (req.session?.user) {
      const state = await queueService.getQueueState(req.query.date);
      return res.json({ authorized: true, viaSession: true, ...state });
    }

    const cookies = parseCookieHeader(req.headers.cookie);
    const existingScreenId = cookies[SCREEN_COOKIE_NAME];
    const screen = await queueService.getOrCreateStatusScreen(existingScreenId);

    if (screen.isNew || existingScreenId !== screen.screenId) {
      res.cookie(SCREEN_COOKIE_NAME, screen.screenId, {
        httpOnly: true,
        sameSite: 'lax',
        maxAge: 365 * 24 * 60 * 60 * 1000
      });
    }

    if (!screen.authorized) {
      return res.json({
        authorized: false,
        pairingCode: screen.pairingCode
      });
    }

    const state = await queueService.getQueueState(req.query.date);
    return res.json({
      authorized: true,
      screenLabel: screen.screenLabel,
      ...state
    });
  } catch (err) {
    sendQueueError(res, err, 'GET /api/status-screen/state', 'Failed to load status screen.');
  }
});

router.post('/status-screen/authorize', requireAuth, requireGroup('Checkin_Clients'), async (req, res) => {
  try {
    const { pairing_code, screen_label } = req.body || {};
    const auditUser = getAuditUser(req);
    const result = await queueService.authorizeStatusScreen(pairing_code, auditUser, screen_label);
    res.json(result);
  } catch (err) {
    sendQueueError(res, err, 'POST /api/status-screen/authorize', 'Failed to authorize status screen.');
  }
});

module.exports = router;
