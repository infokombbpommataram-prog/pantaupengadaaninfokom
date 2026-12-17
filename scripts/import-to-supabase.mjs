#!/usr/bin/env node
/**
 * Impor data Google Sheets (CSV) ke Supabase PostgreSQL.
 *
 * Pemakaian (PowerShell):
 *   $env:SUPABASE_URL="https://quqxpslzettikgghcrpu.supabase.co"
 *   $env:SUPABASE_SERVICE_ROLE_KEY="<service_role_key>"
 *   node scripts/import-to-supabase.mjs
 *
 * Opsi:
 *   --data-dir <folder>   default: ./migration-data
 *   --seed-only           hanya isi data awal (users/harga/ai_settings)
 *
 * Data CSV didapat dari fungsi GAS Migration.gs (exportAllSheetsToDrive)
 * atau File -> Download -> CSV per sheet. File yang dibaca:
 *   users.csv, tickets.csv, ticket_items.csv, ticket_dokumen.csv,
 *   ticket_history.csv, fa_detail.csv, fa_detail_backup.csv,
 *   harga_referensi.csv, ai_settings.csv
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import process from 'node:process';

const SUPABASE_URL = String(process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const SERVICE_KEY = String(process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();

const argv = process.argv.slice(2);
if (argv.includes('--help') || argv.includes('-h')) {
  console.log(`Impor CSV Google Sheets ke Supabase

Env wajib:
  SUPABASE_URL              contoh: https://<project-ref>.supabase.co
  SUPABASE_SERVICE_ROLE_KEY service_role key (JANGAN pakai anon key)

Opsi:
  --data-dir <folder>       default: ./migration-data
  --seed-only               seed default users/harga/ai_settings tanpa CSV
`);
  process.exit(0);
}

if (!SUPABASE_URL || !SERVICE_KEY) {
  console.error('SUPABASE_URL dan SUPABASE_SERVICE_ROLE_KEY wajib diisi di environment.');
  process.exit(1);
}

const seedOnly = argv.includes('--seed-only');
let dataDir = path.resolve('migration-data');
const dirIdx = argv.indexOf('--data-dir');
if (dirIdx !== -1 && argv[dirIdx + 1]) dataDir = path.resolve(argv[dirIdx + 1]);

// ============================================================
// CSV PARSER (mendukung quote, comma, newline di dalam cell)
// ============================================================

function parseCsv(text) {
  const src = String(text || '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      if (field === '') inQuotes = true;
      else field += ch;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\r') {
      // abaikan CR; newline ditangani oleh \n
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return rows.filter((r) => r.some((c) => String(c).trim() !== ''));
}

function readCsvObjects(table) {
  const file = path.join(dataDir, `${table}.csv`);
  if (!fs.existsSync(file)) return null;
  const rows = parseCsv(fs.readFileSync(file, 'utf8'));
  if (rows.length === 0) return [];
  const headers = rows[0].map((h) => String(h).trim());
  const objects = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    if (r.every((c) => String(c).trim() === '')) continue;
    const obj = {};
    headers.forEach((h, idx) => { obj[h] = r[idx] !== undefined ? r[idx] : ''; });
    objects.push(obj);
  }
  return objects;
}

// ============================================================
// TRANSFORMASI NILAI
// ============================================================

function text(v, fallback = '') {
  if (v === null || v === undefined) return fallback;
  return String(v);
}

function clean(v, fallback = '') {
  return text(v, fallback).trim();
}

function toBool(v) {
  const s = String(v ?? '').trim().toUpperCase();
  return s === 'TRUE' || s === '1' || s === 'YA' || s === 'YES';
}

function toNumber(v, fallback = 0) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : fallback;
  let s = String(v ?? '').trim();
  if (!s) return fallback;
  s = s.replace(/Rp/gi, '').replace(/\s/g, '');
  if (s.includes('.') && s.includes(',')) {
    if (s.lastIndexOf(',') > s.lastIndexOf('.')) s = s.replace(/\./g, '').replace(',', '.');
    else s = s.replace(/,/g, '');
  } else if (s.includes(',')) {
    if (/^-?\d{1,3}(,\d{3})+$/.test(s)) s = s.replace(/,/g, '');
    else s = s.replace(',', '.');
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : fallback;
}

function dateOnly(v) {
  const s = String(v ?? '').trim();
  if (!s) return null;
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const dmy = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[ T].*)?$/);
  if (dmy) {
    const a = Number(dmy[1]);
    const b = Number(dmy[2]);
    const y = dmy[3];
    // Default format Indonesia DD/MM/YYYY; jika angka pertama <=12 dan kedua >12, berarti M/D/YYYY.
    let day;
    let month;
    if (a > 12) { day = a; month = b; }
    else if (b > 12) { day = b; month = a; }
    else { day = a; month = b; }
    return `${y}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }
  const d = new Date(s);
  if (!Number.isNaN(d.getTime())) return d.toISOString().slice(0, 10);
  return null;
}

function isoTimestamp(v) {
  const s = String(v ?? '').trim();
  if (!s) return null;
  // Exporter GAS menulis waktu Asia/Makassar tanpa zona, mis. 2026-12-17T10:30:00
  const local = s.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?)$/);
  if (local) {
    const d = new Date(`${local[1]}T${local[2].length === 5 ? local[2] + ':00' : local[2]}+08:00`);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function hashIfNeeded(rawPassword) {
  const s = String(rawPassword ?? '');
  if (s.startsWith('pbkdf2_sha256$')) return s;
  const salt = crypto.randomBytes(16);
  const hash = crypto.pbkdf2Sync(s, salt, 120000, 32, 'sha256');
  return `pbkdf2_sha256$120000$${salt.toString('base64')}$${hash.toString('base64')}`;
}

// ============================================================
// TRANSFORMASI TABEL
// ============================================================

const transforms = {
  users: (r) => ({
    username: clean(r.username).toLowerCase(),
    password: hashIfNeeded(r.password),
    role: clean(r.role, 'user') || 'user',
    nama: text(r.nama),
    unit: text(r.unit),
    active: String(r.active ?? '').trim() === '' ? true : toBool(r.active)
  }),

  fa_detail: (r) => transformFaRow(r),
  fa_detail_backup: (r) => transformFaRow(r),

  tickets: (r) => ({
    id: clean(r.id),
    stage: clean(r.stage, 'permintaan_diusulkan') || 'permintaan_diusulkan',
    substatus: text(r.substatus),
    nodin_nomor: text(r.nodin_nomor),
    nodin_tanggal: dateOnly(r.nodin_tanggal),
    perihal: text(r.perihal),
    pemohon_nama: text(r.pemohon_nama),
    pemohon_unit: text(r.pemohon_unit),
    total_estimasi: toNumber(r.total_estimasi),
    total_final: toNumber(r.total_final),
    nilai_sp2d: toNumber(r.nilai_sp2d),
    nomor_sp2d: text(r.nomor_sp2d),
    tanggal_sp2d: dateOnly(r.tanggal_sp2d),
    vendor: text(r.vendor),
    created_by: text(r.created_by),
    created_at: isoTimestamp(r.created_at),
    updated_by: text(r.updated_by),
    updated_at: isoTimestamp(r.updated_at),
    catatan_pbj: text(r.catatan_pbj),
    catatan_tolak: text(r.catatan_tolak)
  }),

  ticket_items: (r) => ({
    id: clean(r.id),
    ticket_id: clean(r.ticket_id),
    nama_barang: text(r.nama_barang),
    spesifikasi: text(r.spesifikasi),
    jumlah: toNumber(r.jumlah, 1),
    satuan: clean(r.satuan, 'pcs') || 'pcs',
    mak_full: text(r.mak_full),
    output_kode: text(r.output_kode),
    akun_kode: text(r.akun_kode),
    estimasi_harga: toNumber(r.estimasi_harga),
    harga_final: toNumber(r.harga_final),
    keterangan: text(r.keterangan)
  }),

  ticket_dokumen: (r) => ({
    id: clean(r.id),
    ticket_id: clean(r.ticket_id),
    jenis: text(r.jenis),
    stage_upload: text(r.stage_upload),
    filename: text(r.filename),
    gdrive_file_id: text(r.gdrive_file_id),
    gdrive_url: text(r.gdrive_url),
    gdrive_view_url: text(r.gdrive_view_url),
    mime_type: clean(r.mime_type, 'application/pdf') || 'application/pdf',
    file_size_kb: toNumber(r.file_size_kb),
    uploaded_by: text(r.uploaded_by),
    uploaded_at: isoTimestamp(r.uploaded_at)
  }),

  ticket_history: (r) => ({
    ticket_id: clean(r.ticket_id),
    stage_lama: text(r.stage_lama),
    stage_baru: text(r.stage_baru),
    substatus: text(r.substatus),
    keterangan: text(r.keterangan),
    updated_by: text(r.updated_by),
    updated_at: isoTimestamp(r.updated_at)
  }),

  harga_referensi: (r) => ({
    id: clean(r.id),
    kategori: clean(r.kategori, 'Cetak') || 'Cetak',
    nama_item: text(r.nama_item),
    satuan: clean(r.satuan, 'pcs') || 'pcs',
    harga: toNumber(r.harga),
    keterangan: text(r.keterangan),
    updated_by: text(r.updated_by),
    updated_at: isoTimestamp(r.updated_at)
  }),

  ai_settings: (r) => ({
    key: clean(r.key),
    value: text(r.value)
  })
};

function transformFaRow(r) {
  return {
    upload_id: text(r.upload_id),
    periode: dateOnly(r.periode),
    output_kode: clean(r.output_kode).toUpperCase(),
    mak_full: clean(r.mak_full),
    program: text(r.program),
    kegiatan: text(r.kegiatan),
    output: text(r.output),
    komponen: text(r.komponen),
    subkomponen: text(r.subkomponen),
    akun_kode: text(r.akun_kode),
    akun_nama: text(r.akun_nama),
    item_no: text(r.item_no),
    item_nama: text(r.item_nama),
    pagu: toNumber(r.pagu),
    realisasi_lalu: toNumber(r.realisasi_lalu),
    realisasi_ini: toNumber(r.realisasi_ini),
    realisasi_total: toNumber(r.realisasi_total),
    sisa: toNumber(r.sisa),
    persen: toNumber(r.persen)
  };
}

// ============================================================
// REST HELPERS
// ============================================================

async function rest(method, pathname, options = {}) {
  const headers = {
    apikey: SERVICE_KEY,
    Authorization: `Bearer ${SERVICE_KEY}`,
    ...(options.headers || {})
  };
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';

  const res = await fetch(`${SUPABASE_URL}${pathname}`, {
    method,
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`${method} ${pathname} -> HTTP ${res.status}: ${text.slice(0, 600)}`);
  }
  return text ? JSON.parse(text) : null;
}

async function clearTable(table, pkColumn) {
  await rest('DELETE', `/rest/v1/${table}?${encodeURIComponent(pkColumn)}=not.is.null`, {
    headers: { Prefer: 'return=minimal' }
  });
}

async function insertRows(table, rows, chunkSize = 400) {
  for (let i = 0; i < rows.length; i += chunkSize) {
    const chunk = rows.slice(i, i + chunkSize);
    await rest('POST', `/rest/v1/${table}`, {
      headers: { Prefer: 'return=minimal' },
      body: chunk
    });
  }
}

async function countRows(table, pkColumn = 'id') {
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/${table}?select=${encodeURIComponent(pkColumn)}`, {
      method: 'HEAD',
      headers: {
        apikey: SERVICE_KEY,
        Authorization: `Bearer ${SERVICE_KEY}`,
        Prefer: 'count=exact',
        Range: '0-0'
      }
    });
    const range = res.headers.get('content-range') || '';
    const m = range.match(/\/(\d+)$/);
    if (m) return Number(m[1]);
  } catch (_) {}
  const rows = await rest('GET', `/rest/v1/${table}?select=${encodeURIComponent(pkColumn)}`);
  return Array.isArray(rows) ? rows.length : 0;
}

async function hasRows(table, pkColumn = 'id') {
  const res = await rest('GET', `/rest/v1/${table}?select=${encodeURIComponent(pkColumn)}&limit=1`);
  return Array.isArray(res) && res.length > 0;
}

// ============================================================
// SEED DEFAULT
// ============================================================

async function seedDefaults() {
  if (!(await hasRows('users', 'username'))) {
    const defaultHash = hashIfNeeded('adaptif 2025');
    await insertRows('users', [
      { username: 'admin', password: defaultHash, role: 'admin', nama: 'Administrator', unit: 'Tata Usaha / Infokom', active: true },
      { username: 'user', password: defaultHash, role: 'user', nama: 'Staff Infokom', unit: 'Tim Infokom', active: true },
      { username: 'pbj', password: defaultHash, role: 'pbj', nama: 'Petugas PBJ', unit: 'Unit Pengadaan (PBJ)', active: true }
    ]);
    console.log('  + seed users default (admin/user/pbj, password: adaptif 2025)');
  }

  if (!(await hasRows('harga_referensi', 'id'))) {
    const nowIso = new Date().toISOString();
    await insertRows('harga_referensi', [
      ['HR-001', 'Cetak', 'Spanduk', 'm2', 55000, 'Harga rata-rata vendor lokal per m2', 'admin', nowIso],
      ['HR-002', 'Cetak', 'Baliho', 'm2', 65000, 'Cetak baliho outdoor per m2', 'admin', nowIso],
      ['HR-003', 'Cetak', 'Poster A3', 'lembar', 12000, 'Art paper 260gr per lembar', 'admin', nowIso],
      ['HR-004', 'Cetak', 'Poster A2', 'lembar', 18000, 'Art paper 260gr per lembar', 'admin', nowIso],
      ['HR-005', 'Display', 'X-Banner', 'pcs', 120000, 'Cetak + tiang X-Banner 60x160cm', 'admin', nowIso],
      ['HR-006', 'Cetak', 'Brosur A5', 'paket', 85000, 'Per 100 lembar bolak-balik', 'admin', nowIso],
      ['HR-007', 'Cetak', 'Stiker A4', 'lembar', 15000, 'Stiker vinyl anti air', 'admin', nowIso],
      ['HR-008', 'Perlengkapan', 'Bingkai A3', 'pcs', 480000, 'Bingkai A3 + cetak sertifikat', 'admin', nowIso],
      ['HR-009', 'Cetak', 'Sertifikat', 'pcs', 25000, 'Cetak sertifikat kertas linen/concord', 'admin', nowIso]
    ].map((a) => ({
      id: a[0], kategori: a[1], nama_item: a[2], satuan: a[3], harga: a[4],
      keterangan: a[5], updated_by: a[6], updated_at: a[7]
    })));
    console.log('  + seed harga_referensi default (9 item)');
  }

  if (!(await hasRows('ai_settings', 'key'))) {
    await insertRows('ai_settings', [
      { key: 'ai_endpoint', value: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions' },
      { key: 'ai_model', value: 'gemini-2.5-flash' },
      { key: 'ai_api_key', value: '' },
      { key: 'ai_last_test', value: '' },
      { key: 'ai_last_test_status', value: '' },
      { key: 'drive_root_folder_id', value: '' }
    ]);
    console.log('  + seed ai_settings default');
  }
}

// ============================================================
// MAIN
// ============================================================

const importOrder = [
  'users',
  'tickets',
  'ticket_items',
  'ticket_dokumen',
  'ticket_history',
  'fa_detail',
  'fa_detail_backup',
  'harga_referensi',
  'ai_settings'
];

const deleteOrder = [
  ['sessions', 'token'],
  ['ticket_history', 'id'],
  ['ticket_dokumen', 'id'],
  ['ticket_items', 'id'],
  ['tickets', 'id'],
  ['fa_detail_backup', 'id'],
  ['fa_detail', 'id'],
  ['harga_referensi', 'id'],
  ['ai_settings', 'key'],
  ['users', 'username']
];

const pkByTable = {
  users: 'username',
  tickets: 'id',
  ticket_items: 'id',
  ticket_dokumen: 'id',
  ticket_history: 'id',
  fa_detail: 'id',
  fa_detail_backup: 'id',
  harga_referensi: 'id',
  ai_settings: 'key'
};

async function main() {
  console.log(`Target Supabase: ${SUPABASE_URL}`);

  if (seedOnly) {
    console.log('Mode --seed-only: mengisi seed default...');
    await seedDefaults();
    console.log('Selesai seed.');
    return;
  }

  if (!fs.existsSync(dataDir)) {
    console.error(`Folder data tidak ditemukan: ${dataDir}`);
    console.error('Export CSV dari Google Sheets (lihat google-apps-script/Migration.gs), lalu taruh di folder tersebut.');
    console.error('Atau jalankan dengan --seed-only untuk database kosong.');
    process.exit(1);
  }

  const sources = {};
  for (const table of importOrder) {
    const rows = readCsvObjects(table);
    sources[table] = rows;
    if (rows === null) console.log(`  - ${table}.csv tidak ada, dilewati`);
    else console.log(`  - ${table}.csv: ${rows.length} baris`);
  }

  console.log('\nMembersihkan tabel lama...');
  for (const [table, pk] of deleteOrder) {
    await clearTable(table, pk);
  }

  console.log('\nMengimpor data...');
  for (const table of importOrder) {
    const rows = sources[table];
    if (rows === null) continue;
    const transform = transforms[table];
    const mapped = rows.map(transform).filter((r) => {
      if (table === 'users') return !!r.username;
      if (table === 'tickets' || table === 'ticket_items' || table === 'ticket_dokumen') return !!r.id;
      if (table === 'ticket_history') return !!r.ticket_id;
      if (table === 'fa_detail' || table === 'fa_detail_backup') return !!r.mak_full;
      if (table === 'harga_referensi') return !!r.id;
      if (table === 'ai_settings') return !!r.key;
      return true;
    });
    if (mapped.length > 0) await insertRows(table, mapped);
    console.log(`  ✓ ${table}: ${mapped.length} baris diimpor`);
  }

  // Bersihkan sesi lama agar semua user login ulang.
  await clearTable('sessions', 'token');

  console.log('\nMemastikan seed default ada...');
  await seedDefaults();

  console.log('\nVerifikasi jumlah baris:');
  let faSummary = '';
  for (const table of ['users', 'tickets', 'ticket_items', 'ticket_dokumen', 'ticket_history', 'fa_detail', 'fa_detail_backup', 'harga_referensi', 'ai_settings']) {
    const count = await countRows(table, pkByTable[table]);
    console.log(`  ${table.padEnd(20)}: ${count}`);
    if (table === 'fa_detail' && Array.isArray(sources.fa_detail)) {
      const totalPagu = sources.fa_detail.reduce((sum, r) => sum + toNumber(r.pagu), 0);
      faSummary = `  total_pagu fa_detail (dari CSV): ${totalPagu}`;
    }
  }
  if (faSummary) console.log(faSummary);
  console.log('\nMigrasi selesai.');
}

main().catch((err) => {
  console.error('\nGAGAL:', err.message || err);
  process.exit(1);
});
