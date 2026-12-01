'use strict';
const fs = require('node:fs');
const {createHash} = require('node:crypto');
const {DatabaseSync} = require('node:sqlite');

function requireDigest(value) {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) throw Error('restore_source_sha256_required');
  return value;
}

function requireDatabaseFile(filename) {
  if (!filename || filename === ':memory:' || !fs.lstatSync(filename, {throwIfNoEntry: false})?.isFile()) {
    throw Error('restored_database_file_required');
  }
}

function requireCanonicalCatalog(db) {
  const names = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(row => row.name));
  if (!['catalog_publication', 'catalog_imports', 'catalog_records', 'sites', 'jobs', 'evidence', 'collector_control', 'collector_profiles', 'measurement_control', 'measurement_profiles'].every(name => names.has(name)) ||
      !db.prepare('SELECT 1 FROM collector_control WHERE id=1').get() || !db.prepare('SELECT 1 FROM measurement_control WHERE id=1').get()) {
    throw Error('restored_database_not_canonical');
  }
  if (!db.prepare(`SELECT 1 FROM catalog_publication p JOIN catalog_imports i ON i.id = p.snapshot_id
    WHERE p.singleton=1 AND EXISTS (SELECT 1 FROM catalog_records r WHERE r.snapshot_id=i.id)
    AND NOT EXISTS (SELECT 1 FROM catalog_records r WHERE r.snapshot_id<>i.id)`).get()) throw Error('restored_catalog_snapshot_required');
}

function checkStartupDatabase({filename, startupMode, restoreSha256}) {
  if (startupMode === 'local-seed') {
    if (filename && filename !== ':memory:' && fs.lstatSync(filename, {throwIfNoEntry: false})) {
      requireDatabaseFile(filename);
      const db = new DatabaseSync(filename, {readOnly: true});
      try {
        if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name='observatory_database_origin'").get()) throw Error('local_seed_forbidden_on_attested_database');
      } finally { db.close(); }
    }
    return;
  }
  if (startupMode !== 'restore') throw Error('invalid_database_startup_mode');
  const expected = requireDigest(restoreSha256);
  requireDatabaseFile(filename);
  const db = new DatabaseSync(filename, {readOnly: true});
  try {
    requireCanonicalCatalog(db);
    const marker = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='observatory_database_origin'").get();
    if (!marker || db.prepare('SELECT source_sha256 FROM observatory_database_origin WHERE id=1').get()?.source_sha256 !== expected) {
      throw Error('restored_database_origin_mismatch');
    }
  } finally { db.close(); }
}

async function attestRestoredDatabase(filename, restoreSha256) {
  const expected = requireDigest(restoreSha256);
  requireDatabaseFile(filename);
  const requireOffline = () => {
    for (const suffix of ['-wal', '-journal']) {
      if (fs.statSync(filename + suffix, {throwIfNoEntry: false})?.size) throw Error('checkpointed_restore_copy_required');
    }
  };
  requireOffline();
  const db = new DatabaseSync(filename);
  try {
    // Only use this on a staged restore, before any API/collector starts. Keep
    // other SQLite writers out while hashing the exact input and marking origin.
    db.exec('BEGIN IMMEDIATE');
    requireOffline();
    const hash = createHash('sha256');
    for await (const chunk of fs.createReadStream(filename)) hash.update(chunk);
    if (hash.digest('hex') !== expected) throw Error('restore_source_sha256_mismatch');
    requireCanonicalCatalog(db);
    const integrity = db.prepare('PRAGMA integrity_check').all();
    if (integrity.length !== 1 || Object.values(integrity[0])[0] !== 'ok' || db.prepare('PRAGMA foreign_key_check').get()) {
      throw Error('restored_database_integrity_failed');
    }
    db.exec(`CREATE TABLE IF NOT EXISTS observatory_database_origin(id INTEGER PRIMARY KEY CHECK(id=1), source_sha256 TEXT NOT NULL);
      `);
    db.prepare('INSERT INTO observatory_database_origin VALUES (1,?) ON CONFLICT(id) DO UPDATE SET source_sha256=excluded.source_sha256').run(expected);
    db.exec('COMMIT');
  } finally { db.close(); }
}

if (require.main === module) {
  attestRestoredDatabase(process.argv[2], process.argv[3]).then(() => console.log('Verified staged database origin.')).catch(error => {
    const known = /^(restore_source_sha256_required|restore_source_sha256_mismatch|restored_database_file_required|restored_database_not_canonical|restored_catalog_snapshot_required|restored_database_integrity_failed|checkpointed_restore_copy_required)$/;
    console.error(known.test(error?.message) ? error.message : 'Database origin verification failed; private details suppressed.');
    process.exitCode = 1;
  });
}
module.exports = {attestRestoredDatabase, checkStartupDatabase};
