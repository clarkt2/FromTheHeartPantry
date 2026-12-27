#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');

// Resolve app directory: prefer APP_DIR env var, otherwise sibling FromTheHeartPantry folder
const defaultAppDir = path.resolve(__dirname, '..', 'FromTheHeartPantry');
const appDir = path.resolve(process.env.APP_DIR || (fs.existsSync(defaultAppDir) ? defaultAppDir : '/opt/pantry/prod/FromTheHeartPantry'));

// Ensure dotenv loads the target environment's .env from appDir
process.chdir(appDir);

const ExcelJS = require(path.join(appDir, 'node_modules', 'exceljs'));
const config = require(path.join(appDir, 'config', 'environments'));
const db = require(path.join(appDir, 'services', 'db'));
const { getEasternDateString } = require(path.join(appDir, 'utils', 'datetime'));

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

const backupDir = path.resolve(process.env.BACKUP_DIR || '/opt/pantry/shared/backups');
const retentionDays = Math.max(1, Number(process.env.BACKUP_RETENTION_DAYS) || 7);

function pruneOldBackups(dir, schema, keepDays) {
  const prefix = `${schema}_backup_`;
  const cutoffMs = Date.now() - keepDays * 24 * 60 * 60 * 1000;
  let removed = 0;

  for (const name of fs.readdirSync(dir)) {
    if (!name.startsWith(prefix) || !name.endsWith('.xlsx')) continue;
    const fullPath = path.join(dir, name);
    try {
      const stat = fs.statSync(fullPath);
      if (stat.isFile() && stat.mtimeMs < cutoffMs) {
        fs.unlinkSync(fullPath);
        removed++;
        console.log(`[BACKUP] Pruned old backup: ${name}`);
      }
    } catch (err) {
      console.warn(`[BACKUP] Could not prune ${name}:`, err.message);
    }
  }

  return removed;
}

async function run() {
  const schema = config.current.dbUser;
  const dateStr = getEasternDateString();
  const finalName = `${schema}_backup_${dateStr}.xlsx`;
  const finalPath = path.join(backupDir, finalName);
  const tmpPath = `${finalPath}.tmp`;

  fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(backupDir, 0o700); } catch (_) {}

  console.log(`[BACKUP] Starting Excel export for ${config.current.name} (${schema}) -> ${finalPath}`);

  await db.initialize();
  try {
    const workbook = new ExcelJS.Workbook();
    for (const table of TABLES) {
      const result = await db.execute(`SELECT * FROM ${table}`);
      const sheet = workbook.addWorksheet(table);
      if (result.metaData) {
        sheet.columns = result.metaData.map(col => ({ header: col.name, key: col.name, width: 20 }));
        sheet.addRows(result.rows);
      }
      console.log(`[BACKUP]   ${table}: ${result.rows.length} rows`);
    }

    await workbook.xlsx.writeFile(tmpPath);
    fs.chmodSync(tmpPath, 0o600);
    fs.renameSync(tmpPath, finalPath);
    console.log(`[BACKUP] Wrote ${finalPath} (mode 600)`);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch (_) {}
    throw err;
  } finally {
    await db.close();
  }

  pruneOldBackups(backupDir, schema, retentionDays);
  console.log('[BACKUP] Completed successfully.');
}

run().catch(err => {
  console.error('[BACKUP ERROR]', err.message || err);
  process.exit(1);
});
