/**
 * Supabase Edge Function: api
 * Pengganti router Google Apps Script (Code.gs + seluruh *.gs) untuk data DB.
 * Google Drive upload/delete tetap ditangani adapter GAS terpisah.
 *
 * Deploy: supabase functions deploy api --no-verify-jwt
 */

import { createClient } from 'jsr:@supabase/supabase-js@2';
import {
  hashPassword,
  verifyPassword,
  isHashedPassword,
  sha256Hex,
  extractOutputKode,
  extractAkunKode,
  makassarParts,
  computeFaSummary,
  computeInsight
} from './logic.ts';

const CORS_ORIGIN = Deno.env.get('ALLOWED_ORIGIN') || '*';
const DRIVE_ADAPTER_URL = Deno.env.get('DRIVE_ADAPTER_URL') || '';

const corsHeaders = {
  'Access-Control-Allow-Origin': CORS_ORIGIN,
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS'
};

const supabase = createClient(
  Deno.env.get('SUPABASE_URL') || '',
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '',
  { auth: { persistSession: false, autoRefreshToken: false } }
);

class ApiError extends Error {
  code: number;
  constructor(message: string, code = 400) {
    super(message);
    this.code = code;
  }
}

function jsonResponse(payload: any, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8' }
  });
}

function ok(data: any): Response {
  return jsonResponse({ success: true, data });
}

function fail(message: string, code = 400): never {
  throw new ApiError(message, code);
}

function requireRole(user: any, allowedRoles: string[]) {
  if (!user || !allowedRoles.includes(user.role)) {
    fail('Forbidden: Anda tidak memiliki akses untuk tindakan ini.', 403);
  }
}

function dbError(error: any): never {
  throw new ApiError(error?.message || String(error), 500);
}

async function readParams(req: Request, url: URL): Promise<any> {
  const params: any = {};
  url.searchParams.forEach((v, k) => { params[k] = v; });
  if (req.method === 'GET' || req.method === 'HEAD') return params;

  const text = await req.text();
  if (!text) return params;
  let body: any;
  try {
    body = JSON.parse(text);
  } catch (_) {
    fail('Body JSON tidak valid.', 400);
  }
  if (body && typeof body === 'object' && !Array.isArray(body)) Object.assign(params, body);
  return params;
}

/**
 * Ambil semua baris dengan pagination (default PostgREST Supabase membatasi 1000 baris/request).
 */
async function selectAll(table: string, columns: string, configure?: (q: any) => any): Promise<any[]> {
  const rows: any[] = [];
  const pageSize = 1000;
  for (let from = 0; ; from += pageSize) {
    let q = supabase.from(table).select(columns);
    if (configure) q = configure(q);
    q = q.range(from, from + pageSize - 1);
    const { data, error } = await q;
    if (error) dbError(error);
    rows.push(...(data || []));
    if (!data || data.length < pageSize) break;
  }
  return rows;
}

async function maybeSingle(table: string, columns: string, column: string, value: any): Promise<any> {
  const { data, error } = await supabase.from(table).select(columns).eq(column, value).maybeSingle();
  if (error) dbError(error);
  return data;
}

async function validateToken(token: string): Promise<any | null> {
  if (!token) return null;
  const tokenHash = await sha256Hex(token);
  const { data: session, error } = await supabase
    .from('sessions')
    .select('token, username, role, nama, expires_at')
    .eq('token', tokenHash)
    .maybeSingle();
  if (error) dbError(error);
  if (!session) return null;

  if (new Date(session.expires_at).getTime() <= Date.now()) {
    await supabase.from('sessions').delete().eq('token', tokenHash);
    return null;
  }
  return { username: session.username, role: session.role, nama: session.nama };
}

// ============================================================
// AUTH
// ============================================================

async function handleLogin(params: any): Promise<any> {
  const username = String(params.username || params.email || '').trim().toLowerCase();
  const password = String(params.password || '');
  if (!username || !password) fail('Username dan password wajib diisi.', 400);

  const found = await maybeSingle('users', '*', 'username', username);
  if (!found) fail('Username tidak ditemukan.', 401);
  if (found.active === false || String(found.active).toUpperCase() === 'FALSE') {
    fail('Akun Anda dinonaktifkan. Hubungi Admin.', 403);
  }

  const stored = String(found.password || '');
  const valid = await verifyPassword(password, stored);
  if (!valid) fail('Password salah.', 401);

  // Upgrade otomatis password plaintext hasil impor lama ke hash PBKDF2.
  if (!isHashedPassword(stored)) {
    const hashed = await hashPassword(password);
    const { error } = await supabase.from('users').update({ password: hashed }).eq('username', found.username);
    if (error) dbError(error);
  }

  const token = crypto.randomUUID();
  const tokenHash = await sha256Hex(token);
  const now = new Date();
  const expires = new Date(now.getTime() + 8 * 60 * 60 * 1000);

  await supabase.from('sessions').delete().lt('expires_at', now.toISOString());

  const { error: insErr } = await supabase.from('sessions').insert({
    token: tokenHash,
    username: found.username,
    role: found.role,
    nama: found.nama,
    created_at: now.toISOString(),
    expires_at: expires.toISOString()
  });
  if (insErr) dbError(insErr);

  return {
    token,
    user: {
      username: found.username,
      role: found.role,
      nama: found.nama,
      unit: found.unit || ''
    },
    expires_at: expires.toISOString()
  };
}

async function handleLogout(params: any): Promise<any> {
  if (params.token) {
    const tokenHash = await sha256Hex(String(params.token));
    await supabase.from('sessions').delete().eq('token', tokenHash);
  }
  return { message: 'Berhasil logout.' };
}

// ============================================================
// TICKETS
// ============================================================

async function getTickets(params: any, user: any): Promise<any> {
  const [tickets, items, docs] = await Promise.all([
    selectAll('tickets', '*', (q) => q.order('created_at', { ascending: false }).order('id', { ascending: false })),
    selectAll('ticket_items', '*', (q) => q.order('id', { ascending: true })),
    selectAll('ticket_dokumen', '*', (q) => q.order('uploaded_at', { ascending: true }).order('id', { ascending: true }))
  ]);

  const filterStage = params.stage || '';
  const filterOutput = params.output_kode || '';
  const onlyMine = params.only_mine === 'true' || params.only_mine === true;

  const itemsByTicket: Record<string, any[]> = {};
  items.forEach((it) => {
    if (!itemsByTicket[it.ticket_id]) itemsByTicket[it.ticket_id] = [];
    itemsByTicket[it.ticket_id].push(it);
  });
  const docsByTicket: Record<string, any[]> = {};
  docs.forEach((d) => {
    if (!docsByTicket[d.ticket_id]) docsByTicket[d.ticket_id] = [];
    docsByTicket[d.ticket_id].push(d);
  });

  const result: any[] = [];
  tickets.forEach((t) => {
    if (onlyMine && t.created_by !== user.username) return;
    if (filterStage && t.stage !== filterStage) return;

    const tItems = itemsByTicket[t.id] || [];
    if (filterOutput) {
      const hasOutput = tItems.some((it) => it.output_kode === filterOutput);
      if (!hasOutput) return;
    }
    const tDocs = docsByTicket[t.id] || [];
    t.items = tItems;
    t.dokumen_count = tDocs.length;
    t.dokumen_stage2 = {
      nodin: tDocs.some((d) => d.jenis === 'nodin'),
      desain: tDocs.some((d) => d.jenis === 'desain'),
      spb: tDocs.some((d) => d.jenis === 'spb')
    };
    result.push(t);
  });

  return { tickets: result };
}

async function getTicketDetail(params: any): Promise<any> {
  const id = params.id || params.ticket_id;
  if (!id) fail('ID ticket wajib diisi.', 400);

  const ticket = await maybeSingle('tickets', '*', 'id', id);
  if (!ticket) fail('Ticket tidak ditemukan.', 404);

  const [items, dokumen, history] = await Promise.all([
    selectAll('ticket_items', '*', (q) => q.eq('ticket_id', id).order('id', { ascending: true })),
    selectAll('ticket_dokumen', '*', (q) => q.eq('ticket_id', id).order('uploaded_at', { ascending: true }).order('id', { ascending: true })),
    selectAll('ticket_history', 'ticket_id,stage_lama,stage_baru,substatus,keterangan,updated_by,updated_at', (q) => q.eq('ticket_id', id).order('id', { ascending: true }))
  ]);

  return { ticket, items, dokumen, history };
}

async function createTicket(params: any, user: any): Promise<any> {
  const items: any[] = Array.isArray(params.items) ? params.items : [];
  if (!items.length) fail('Minimal harus ada 1 item barang.', 400);

  const now = new Date();
  const nowIso = now.toISOString();
  const { yyyyMM } = makassarParts(now);
  const prefix = `PGD-${yyyyMM}-`;

  const existing = await selectAll('tickets', 'id', (q) => q.like('id', `${prefix}%`).order('id', { ascending: true }));
  let seq = 1;
  existing.forEach((t) => {
    const raw = String(t.id).replace(prefix, '');
    const num = parseInt(raw, 10);
    if (!isNaN(num) && num >= seq) seq = num + 1;
  });

  let totalEstimasi = 0;
  items.forEach((it) => { totalEstimasi += Number(it.estimasi_harga) || 0; });

  let ticketId = '';
  let inserted = false;
  for (let attempt = 0; attempt < 10 && !inserted; attempt++) {
    const candidate = prefix + String(seq).padStart(3, '0');
    const { error } = await supabase.from('tickets').insert({
      id: candidate,
      stage: 'permintaan_diusulkan',
      substatus: '',
      nodin_nomor: params.nodin_nomor || '',
      nodin_tanggal: params.nodin_tanggal || null,
      perihal: params.perihal || '',
      pemohon_nama: params.pemohon_nama || user.nama,
      pemohon_unit: params.pemohon_unit || 'Tim Infokom',
      total_estimasi: totalEstimasi,
      total_final: totalEstimasi,
      nilai_sp2d: 0,
      nomor_sp2d: '',
      tanggal_sp2d: null,
      vendor: '',
      created_by: user.username,
      created_at: nowIso,
      updated_by: user.username,
      updated_at: nowIso,
      catatan_pbj: '',
      catatan_tolak: ''
    });
    if (!error) {
      ticketId = candidate;
      inserted = true;
      break;
    }
    if (error.code === '23505') { seq++; continue; }
    dbError(error);
  }
  if (!inserted) fail('Gagal membuat ID ticket unik. Silakan coba lagi.', 500);

  const itemRows = items.map((it, i) => {
    const makFull = String(it.mak_full || '').trim();
    return {
      id: `ITEM-${ticketId}-${String(i + 1).padStart(2, '0')}`,
      ticket_id: ticketId,
      nama_barang: it.nama_barang || '',
      spesifikasi: it.spesifikasi || '',
      jumlah: Number(it.jumlah) || 1,
      satuan: it.satuan || 'pcs',
      mak_full: makFull,
      output_kode: it.output_kode || extractOutputKode(makFull),
      akun_kode: it.akun_kode || extractAkunKode(makFull),
      estimasi_harga: Number(it.estimasi_harga) || 0,
      harga_final: Number(it.estimasi_harga) || 0,
      keterangan: it.keterangan || ''
    };
  });

  const { error: itemsErr } = await supabase.from('ticket_items').insert(itemRows);
  if (itemsErr) {
    await supabase.from('tickets').delete().eq('id', ticketId);
    dbError(itemsErr);
  }

  const { error: histErr } = await supabase.from('ticket_history').insert({
    ticket_id: ticketId,
    stage_lama: '',
    stage_baru: 'permintaan_diusulkan',
    substatus: '',
    keterangan: 'Ticket pengadaan dibuat oleh ' + user.nama,
    updated_by: user.username,
    updated_at: nowIso
  });
  if (histErr) dbError(histErr);

  return {
    ticket_id: ticketId,
    total_estimasi: totalEstimasi,
    message: 'Ticket ' + ticketId + ' berhasil dibuat.'
  };
}

async function reviewDokumen(params: any, user: any): Promise<any> {
  const ticketId = params.ticket_id;
  const decision = params.decision;
  const catatan = params.catatan || '';
  if (!ticketId || !decision) fail('ticket_id dan decision wajib diisi.', 400);

  const target = await maybeSingle('tickets', '*', 'id', ticketId);
  if (!target) fail('Ticket tidak ditemukan.', 404);

  const nowIso = new Date().toISOString();
  const stageLama = target.stage;
  const stageBaru = decision === 'acc' ? 'proses_pengadaan' : 'ditolak';
  const substatusBaru = decision === 'acc' ? 'mencari_vendor' : '';

  const patch: any = {
    stage: stageBaru,
    substatus: substatusBaru,
    updated_by: user.username,
    updated_at: nowIso
  };
  if (decision === 'acc') patch.catatan_pbj = catatan;
  else patch.catatan_tolak = catatan;

  const { error } = await supabase.from('tickets').update(patch).eq('id', ticketId);
  if (error) dbError(error);

  const { error: histErr } = await supabase.from('ticket_history').insert({
    ticket_id: ticketId,
    stage_lama: stageLama,
    stage_baru: stageBaru,
    substatus: substatusBaru,
    keterangan: decision === 'acc'
      ? ('Dokumen di-ACC oleh PBJ. ' + catatan)
      : ('Dokumen ditolak/revisi: ' + catatan),
    updated_by: user.username,
    updated_at: nowIso
  });
  if (histErr) dbError(histErr);

  return { ticket_id: ticketId, stage: stageBaru, substatus: substatusBaru };
}

async function applyItemUpdates(ticketId: string, items: any[]) {
  for (const upd of items) {
    if (!upd || !upd.id) continue;
    const patch: any = {};
    if (upd.nama_barang !== undefined) patch.nama_barang = upd.nama_barang ?? '';
    if (upd.spesifikasi !== undefined) patch.spesifikasi = upd.spesifikasi ?? '';
    if (upd.jumlah !== undefined) patch.jumlah = Number(upd.jumlah) || 0;
    if (upd.satuan !== undefined) patch.satuan = upd.satuan ?? '';
    if (upd.mak_full !== undefined) {
      const mak = upd.mak_full ?? '';
      patch.mak_full = mak;
      patch.output_kode = extractOutputKode(mak);
      patch.akun_kode = extractAkunKode(mak);
    }
    patch.harga_final = Number(upd.harga_final) || 0;
    if (upd.keterangan !== undefined) patch.keterangan = upd.keterangan ?? '';

    const { error } = await supabase
      .from('ticket_items')
      .update(patch)
      .eq('id', upd.id)
      .eq('ticket_id', ticketId);
    if (error) dbError(error);
  }
}

async function updateStage3(params: any, user: any): Promise<any> {
  const ticketId = params.ticket_id;
  if (!ticketId) fail('ticket_id wajib diisi.', 400);

  const target = await maybeSingle('tickets', '*', 'id', ticketId);
  if (!target) fail('Ticket tidak ditemukan.', 404);
  if (target.stage === 'selesai') fail('Ticket sudah selesai (SP2D terbit), tidak dapat diubah lagi.', 400);

  const nowIso = new Date().toISOString();
  let totalFinal = Number(target.total_final) || 0;

  if (Array.isArray(params.items) && params.items.length > 0) {
    totalFinal = 0;
    params.items.forEach((upd: any) => { totalFinal += Number(upd.harga_final) || 0; });
    await applyItemUpdates(ticketId, params.items);
  }

  const newSubstatus = params.substatus !== undefined ? params.substatus : target.substatus;
  const vendor = params.vendor !== undefined ? params.vendor : target.vendor;
  const catatanPbj = params.catatan_pbj !== undefined ? params.catatan_pbj : target.catatan_pbj;

  const { error } = await supabase.from('tickets').update({
    substatus: newSubstatus,
    total_final: totalFinal,
    vendor: vendor,
    updated_by: user.username,
    updated_at: nowIso,
    catatan_pbj: catatanPbj
  }).eq('id', ticketId);
  if (error) dbError(error);

  const { error: histErr } = await supabase.from('ticket_history').insert({
    ticket_id: ticketId,
    stage_lama: target.stage,
    stage_baru: target.stage,
    substatus: newSubstatus,
    keterangan: params.history_note || ('Update Stage 3 (' + newSubstatus + ') - Total Final: ' + totalFinal),
    updated_by: user.username,
    updated_at: nowIso
  });
  if (histErr) dbError(histErr);

  return { ticket_id: ticketId, substatus: newSubstatus, total_final: totalFinal };
}

async function updateTicketItems(params: any, user: any): Promise<any> {
  const ticketId = params.ticket_id;
  if (!ticketId) fail('ticket_id wajib diisi.', 400);

  const target = await maybeSingle('tickets', '*', 'id', ticketId);
  if (!target) fail('Ticket tidak ditemukan.', 404);
  if (target.stage === 'selesai') fail('Ticket sudah selesai (SP2D terbit), tidak dapat diubah lagi.', 400);

  const items = Array.isArray(params.items) ? params.items : [];
  if (!items.length) fail('Daftar item kosong.', 400);

  let totalFinal = 0;
  items.forEach((upd: any) => { totalFinal += Number(upd.harga_final) || 0; });
  await applyItemUpdates(ticketId, items);

  const nowIso = new Date().toISOString();
  const { error } = await supabase.from('tickets').update({
    total_final: totalFinal,
    updated_by: user.username,
    updated_at: nowIso
  }).eq('id', ticketId);
  if (error) dbError(error);

  const { error: histErr } = await supabase.from('ticket_history').insert({
    ticket_id: ticketId,
    stage_lama: target.stage,
    stage_baru: target.stage,
    substatus: target.substatus || '',
    keterangan: 'Ralat harga/detail barang oleh ' + user.nama + ' — Total Final: Rp ' + totalFinal,
    updated_by: user.username,
    updated_at: nowIso
  });
  if (histErr) dbError(histErr);

  return { ticket_id: ticketId, total_final: totalFinal, message: 'Harga & detail barang berhasil disimpan.' };
}

async function selesaiSp2d(params: any, user: any): Promise<any> {
  const ticketId = params.ticket_id;
  const nilaiSp2d = Number(params.nilai_sp2d);
  const nomorSp2d = params.nomor_sp2d || '';
  const tanggalSp2d = params.tanggal_sp2d || new Date().toISOString().slice(0, 10);
  if (!ticketId || isNaN(nilaiSp2d) || nilaiSp2d <= 0) {
    fail('ticket_id dan nilai_sp2d yang valid wajib diisi.', 400);
  }

  const target = await maybeSingle('tickets', '*', 'id', ticketId);
  if (!target) fail('Ticket tidak ditemukan.', 404);

  const nowIso = new Date().toISOString();
  const { error } = await supabase.from('tickets').update({
    stage: 'selesai',
    substatus: 'sp2d_terbit',
    total_final: nilaiSp2d,
    nilai_sp2d: nilaiSp2d,
    nomor_sp2d: nomorSp2d,
    tanggal_sp2d: tanggalSp2d,
    updated_by: user.username,
    updated_at: nowIso
  }).eq('id', ticketId);
  if (error) dbError(error);

  const { error: histErr } = await supabase.from('ticket_history').insert({
    ticket_id: ticketId,
    stage_lama: target.stage,
    stage_baru: 'selesai',
    substatus: 'sp2d_terbit',
    keterangan: 'Pembayaran selesai. SP2D No: ' + nomorSp2d + ' senilai Rp ' + nilaiSp2d,
    updated_by: user.username,
    updated_at: nowIso
  });
  if (histErr) dbError(histErr);

  return { ticket_id: ticketId, stage: 'selesai', nilai_sp2d: nilaiSp2d };
}

// ============================================================
// DOKUMEN (metadata; file fisik di Google Drive via GAS adapter)
// ============================================================

async function registerDokumen(params: any, user: any): Promise<any> {
  const ticketId = params.ticket_id;
  const jenis = params.jenis;
  const filename = params.filename;
  const gdriveFileId = params.gdrive_file_id;
  if (!ticketId || !jenis || !filename || !gdriveFileId) {
    fail('Parameter dokumen tidak lengkap.', 400);
  }

  const stageUpload = params.stage_upload || (['nodin', 'desain', 'spb'].includes(jenis) ? 'stage2' : 'stage3');
  const ticket = await maybeSingle('tickets', '*', 'id', ticketId);
  if (!ticket) fail('Ticket tidak ditemukan.', 404);

  const dokId = 'DOK-' + crypto.randomUUID().slice(0, 8).toUpperCase();
  const nowIso = new Date().toISOString();
  const mimeType = params.mime_type || 'application/pdf';
  const sizeKb = Number(params.file_size_kb) || 0;

  const { error } = await supabase.from('ticket_dokumen').insert({
    id: dokId,
    ticket_id: ticketId,
    jenis: jenis,
    stage_upload: stageUpload,
    filename: filename,
    gdrive_file_id: gdriveFileId,
    gdrive_url: params.gdrive_url || '',
    gdrive_view_url: params.gdrive_view_url || '',
    mime_type: mimeType,
    file_size_kb: sizeKb,
    uploaded_by: user.username,
    uploaded_at: nowIso
  });
  if (error) dbError(error);

  if (stageUpload === 'stage2') {
    const docs = await selectAll('ticket_dokumen', 'jenis', (q) => q.eq('ticket_id', ticketId));
    const hasNodin = docs.some((d) => d.jenis === 'nodin');
    const hasDesain = docs.some((d) => d.jenis === 'desain');
    const hasSpb = docs.some((d) => d.jenis === 'spb');
    if (hasNodin && hasDesain && hasSpb && (ticket.stage === 'permintaan_diusulkan' || ticket.stage === 'ditolak')) {
      const advanceIso = new Date().toISOString();
      const { error: updErr } = await supabase.from('tickets').update({
        stage: 'data_usulan_lengkap',
        updated_by: user.username,
        updated_at: advanceIso
      }).eq('id', ticketId);
      if (updErr) dbError(updErr);

      const { error: histErr } = await supabase.from('ticket_history').insert({
        ticket_id: ticketId,
        stage_lama: ticket.stage,
        stage_baru: 'data_usulan_lengkap',
        substatus: '',
        keterangan: 'Dokumen Nodin, Desain, dan SPB telah lengkap. Menunggu review PBJ.',
        updated_by: user.username,
        updated_at: advanceIso
      });
      if (histErr) dbError(histErr);
    }
  }

  return {
    id: dokId,
    ticket_id: ticketId,
    jenis: jenis,
    filename: filename,
    gdrive_file_id: gdriveFileId,
    gdrive_url: params.gdrive_url || '',
    gdrive_view_url: params.gdrive_view_url || '',
    size_kb: sizeKb
  };
}

async function getDokumen(params: any): Promise<any> {
  const docs = await selectAll('ticket_dokumen', '*', (q) =>
    q.eq('ticket_id', params.ticket_id || '').order('uploaded_at', { ascending: true }).order('id', { ascending: true })
  );
  return { dokumen: docs };
}

async function deleteDokumen(params: any, user: any, token: string): Promise<any> {
  const dokId = params.id;
  if (!dokId) fail('ID dokumen wajib diisi.', 400);

  const target = await maybeSingle('ticket_dokumen', '*', 'id', dokId);
  if (!target) fail('Dokumen tidak ditemukan.', 404);
  if (user.role !== 'admin' && target.uploaded_by !== user.username) {
    fail('Anda hanya bisa menghapus dokumen yang Anda upload.', 403);
  }

  const { error } = await supabase.from('ticket_dokumen').delete().eq('id', dokId);
  if (error) dbError(error);

  // Trash file di Google Drive lewat adapter GAS (jika dikonfigurasi).
  if (DRIVE_ADAPTER_URL && target.gdrive_file_id) {
    try {
      await fetch(DRIVE_ADAPTER_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ action: 'delete_drive_file', token, gdrive_file_id: target.gdrive_file_id })
      });
    } catch (_) {
      // Abaikan: file Drive mungkin sudah terhapus.
    }
  }

  return { message: 'Dokumen berhasil dihapus.' };
}

// ============================================================
// SETTINGS: HARGA REFERENSI, AI, DRIVE
// ============================================================

async function getSettingsMap(): Promise<Record<string, string>> {
  const rows = await selectAll('ai_settings', 'key,value', (q) => q.order('key', { ascending: true }));
  const map: Record<string, string> = {};
  rows.forEach((r) => { map[r.key] = r.value; });
  return map;
}

async function setSettingValue(key: string, value: string) {
  const existing = await maybeSingle('ai_settings', 'key', 'key', key);
  if (existing) {
    const { error } = await supabase.from('ai_settings').update({ value }).eq('key', key);
    if (error) dbError(error);
  } else {
    const { error } = await supabase.from('ai_settings').insert({ key, value });
    if (error) dbError(error);
  }
}

async function getHargaRef(): Promise<any> {
  const rows = await selectAll('harga_referensi', '*', (q) => q.order('id', { ascending: true }));
  return { harga_ref: rows };
}

async function saveHargaRef(params: any, user: any): Promise<any> {
  const nowIso = new Date().toISOString();
  const id = params.id;
  if (id) {
    const existing = await maybeSingle('harga_referensi', 'id', 'id', id);
    if (existing) {
      const { error } = await supabase.from('harga_referensi').update({
        kategori: params.kategori || 'Cetak',
        nama_item: params.nama_item || '',
        satuan: params.satuan || 'pcs',
        harga: Number(params.harga) || 0,
        keterangan: params.keterangan || '',
        updated_by: user.username,
        updated_at: nowIso
      }).eq('id', id);
      if (error) dbError(error);
      return { message: 'Harga referensi diperbarui.', id: id };
    }
  }

  const newId = 'HR-' + crypto.randomUUID().slice(0, 6).toUpperCase();
  const { error } = await supabase.from('harga_referensi').insert({
    id: newId,
    kategori: params.kategori || 'Cetak',
    nama_item: params.nama_item || '',
    satuan: params.satuan || 'pcs',
    harga: Number(params.harga) || 0,
    keterangan: params.keterangan || '',
    updated_by: user.username,
    updated_at: nowIso
  });
  if (error) dbError(error);
  return { message: 'Harga referensi ditambahkan.', id: newId };
}

async function deleteHargaRef(params: any): Promise<any> {
  const id = params.id;
  if (!id) fail('ID wajib diisi.', 400);
  const existing = await maybeSingle('harga_referensi', 'id', 'id', id);
  if (!existing) fail('Item tidak ditemukan.', 404);
  const { error } = await supabase.from('harga_referensi').delete().eq('id', id);
  if (error) dbError(error);
  return { message: 'Item harga dihapus.' };
}

async function getAiSettings(): Promise<any> {
  const map = await getSettingsMap();
  return {
    ai_endpoint: map['ai_endpoint'] || '',
    ai_model: map['ai_model'] || '',
    ai_api_key: map['ai_api_key'] || '',
    ai_last_test: map['ai_last_test'] || '',
    ai_last_test_status: map['ai_last_test_status'] || ''
  };
}

async function saveAiSettings(params: any): Promise<any> {
  if (params.ai_endpoint !== undefined) await setSettingValue('ai_endpoint', String(params.ai_endpoint).trim());
  if (params.ai_model !== undefined) await setSettingValue('ai_model', String(params.ai_model).trim());
  if (params.ai_api_key !== undefined && params.ai_api_key !== '') {
    await setSettingValue('ai_api_key', String(params.ai_api_key).trim());
  }
  return { message: 'Pengaturan AI Router disimpan.' };
}

async function testAi(params: any): Promise<any> {
  const map = await getSettingsMap();
  const endpoint = params.ai_endpoint || map['ai_endpoint'];
  const model = params.ai_model || map['ai_model'];
  const apiKey = params.ai_api_key || map['ai_api_key'];
  if (!endpoint || !model || !apiKey) {
    fail('Endpoint, Model, dan API Key wajib diisi untuk test koneksi.', 400);
  }

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + apiKey
      },
      body: JSON.stringify({
        model: model,
        messages: [{ role: 'user', content: 'Balas hanya dengan kata: OK' }],
        max_tokens: 10
      })
    });
    const code = res.status;
    const body = await res.text();
    const nowIso = new Date().toISOString();
    if (code >= 200 && code < 300) {
      await setSettingValue('ai_last_test', nowIso);
      await setSettingValue('ai_last_test_status', 'success');
      return { status: 'success', code, tested_at: nowIso, reply: body.slice(0, 200) };
    }
    await setSettingValue('ai_last_test', nowIso);
    await setSettingValue('ai_last_test_status', 'failed: ' + code);
    fail('AI endpoint merespons HTTP ' + code + ': ' + body.slice(0, 300), 400);
  } catch (e: any) {
    if (e instanceof ApiError) throw e;
    fail('Gagal menghubungi AI endpoint: ' + (e?.message || String(e)), 500);
  }
}

async function getDriveSettings(): Promise<any> {
  const map = await getSettingsMap();
  return { drive_root_folder_id: map['drive_root_folder_id'] || '' };
}

async function saveDriveSettings(params: any): Promise<any> {
  await setSettingValue('drive_root_folder_id', String(params.drive_root_folder_id || '').trim());
  return { message: 'Folder Root Google Drive disimpan.' };
}

async function getDriveRuntimeConfig(): Promise<any> {
  const map = await getSettingsMap();
  return { drive_root_folder_id: map['drive_root_folder_id'] || '' };
}

// ============================================================
// FA DETAIL & INSIGHT
// ============================================================

const FA_COLS = 'upload_id,periode,output_kode,mak_full,program,kegiatan,output,komponen,subkomponen,akun_kode,akun_nama,item_no,item_nama,pagu,realisasi_lalu,realisasi_ini,realisasi_total,sisa,persen';

async function loadFaRows(): Promise<any[]> {
  return await selectAll('fa_detail', FA_COLS, (q) => q.order('id', { ascending: true }));
}

async function getFaSummary(): Promise<any> {
  const rows = await loadFaRows();
  return computeFaSummary(rows);
}

async function getFaDetail(params: any): Promise<any> {
  let rows = await loadFaRows();
  const outputFilter = params.output_kode || '';
  const makFilter = params.mak_full || '';
  if (outputFilter) rows = rows.filter((r) => r.output_kode === outputFilter);
  if (makFilter) rows = rows.filter((r) => r.mak_full === makFilter);
  return {
    rows,
    periode: rows.length > 0 ? rows[0].periode : null
  };
}

async function getInsight(): Promise<any> {
  const [faRows, tickets, items] = await Promise.all([
    loadFaRows(),
    selectAll('tickets', 'id,stage,substatus', (q) => q.order('id', { ascending: true })),
    selectAll('ticket_items', 'ticket_id,nama_barang,mak_full,output_kode,harga_final,estimasi_harga', (q) => q.order('id', { ascending: true }))
  ]);
  const summary = computeFaSummary(faRows);
  return computeInsight(summary, tickets, items);
}

async function saveFaParsed(params: any, user: any): Promise<any> {
  const rows = Array.isArray(params.rows) ? params.rows : [];
  const periode = params.periode || new Date().toISOString().slice(0, 10);
  if (!rows.length) fail('Data hasil parsing kosong. Data lama tidak diubah.', 400);

  const uploadId = 'FA-' + makassarParts(new Date()).yyyyMMddHHmm;
  const batch: any[] = [];
  const newMakSet: Record<string, boolean> = {};
  let totalPaguBaru = 0;

  for (const r of rows) {
    const outKode = String(r.output_kode || '').toUpperCase().trim();
    if (!['BMB', 'BDC', 'BDB'].includes(outKode)) continue;
    const makFull = String(r.mak_full || '').trim();
    if (!makFull) continue;

    const pagu = Number(r.pagu) || 0;
    const realLalu = Number(r.realisasi_lalu) || 0;
    const realIni = Number(r.realisasi_ini) || 0;
    const realTotal = Number(r.realisasi_total) || (realLalu + realIni);
    const sisa = r.sisa !== undefined ? (Number(r.sisa) || 0) : (pagu - realTotal);
    const persen = pagu > 0 ? Number(((realTotal / pagu) * 100).toFixed(2)) : 0;

    totalPaguBaru += pagu;
    newMakSet[makFull] = true;

    batch.push({
      output_kode: outKode,
      mak_full: makFull,
      program: r.program || 'DR.3165',
      kegiatan: r.kegiatan || outKode,
      output: r.output || '',
      komponen: r.komponen || '',
      subkomponen: r.subkomponen || '',
      akun_kode: r.akun_kode || '',
      akun_nama: r.akun_nama || '',
      item_no: r.item_no || '',
      item_nama: r.item_nama || '',
      pagu,
      realisasi_lalu: realLalu,
      realisasi_ini: realIni,
      realisasi_total: realTotal,
      sisa,
      persen
    });
  }

  if (batch.length === 0 || totalPaguBaru <= 0) {
    fail('Tidak ada baris valid BMB/BDC/BDB (atau total pagu = 0). Data FA Detail lama tetap aman.', 400);
  }

  const { error: rpcErr } = await supabase.rpc('replace_fa_detail', {
    p_upload_id: uploadId,
    p_periode: periode,
    p_rows: batch
  });
  if (rpcErr) dbError(rpcErr);

  const [tickets, ticketItems] = await Promise.all([
    selectAll('tickets', 'id,stage', (q) => q.order('id', { ascending: true })),
    selectAll('ticket_items', 'ticket_id,mak_full', (q) => q.order('id', { ascending: true }))
  ]);

  const activeIds: Record<string, boolean> = {};
  tickets.forEach((t) => {
    if (t.stage !== 'selesai' && t.stage !== 'ditolak') activeIds[t.id] = true;
  });

  const mismatchMaks: string[] = [];
  const mismatchSeen: Record<string, boolean> = {};
  ticketItems.forEach((it) => {
    if (activeIds[it.ticket_id] && it.mak_full && !newMakSet[it.mak_full] && !mismatchSeen[it.mak_full]) {
      mismatchSeen[it.mak_full] = true;
      mismatchMaks.push(it.mak_full);
    }
  });

  return {
    upload_id: uploadId,
    periode: periode,
    saved_count: batch.length,
    total_pagu: totalPaguBaru,
    mismatch_maks: mismatchMaks,
    message: 'Berhasil menyimpan ' + batch.length + ' baris anggaran (BMB/BDC/BDB). Data lama di-backup ke fa_detail_backup.'
  };
}

// ============================================================
// USERS
// ============================================================

async function getUsers(): Promise<any> {
  const rows = await selectAll('users', 'username,role,nama,unit,active', (q) => q.order('username', { ascending: true }));
  return {
    users: rows.map((u) => ({
      username: u.username,
      role: u.role,
      nama: u.nama,
      unit: u.unit,
      active: u.active === true || String(u.active).toUpperCase() === 'TRUE'
    }))
  };
}

async function saveUser(params: any): Promise<any> {
  const username = String(params.username || '').trim().toLowerCase();
  if (!username) fail('Username wajib diisi.', 400);
  const activeVal = params.active !== undefined ? Boolean(params.active) : true;

  const existing = await maybeSingle('users', '*', 'username', username);
  if (existing) {
    const patch: any = {};
    if (params.password) patch.password = await hashPassword(String(params.password));
    if (params.role) patch.role = params.role;
    if (params.nama) patch.nama = params.nama;
    if (params.unit !== undefined) patch.unit = params.unit;
    patch.active = activeVal;
    const { error } = await supabase.from('users').update(patch).eq('username', username);
    if (error) dbError(error);
    return { message: 'User "' + username + '" diperbarui.' };
  }

  if (!params.password) fail('Password wajib diisi untuk user baru.', 400);
  const { error } = await supabase.from('users').insert({
    username: username,
    password: await hashPassword(String(params.password)),
    role: params.role || 'user',
    nama: params.nama || username,
    unit: params.unit || 'Tim Infokom',
    active: activeVal
  });
  if (error) dbError(error);
  return { message: 'User "' + username + '" berhasil ditambahkan.' };
}

async function deleteUser(params: any): Promise<any> {
  const username = String(params.username || '').trim().toLowerCase();
  if (username === 'admin') fail('Akun admin utama tidak boleh dihapus.', 400);
  const existing = await maybeSingle('users', 'username', 'username', username);
  if (!existing) fail('User tidak ditemukan.', 404);
  const { error } = await supabase.from('users').delete().eq('username', username);
  if (error) dbError(error);
  return { message: 'User "' + username + '" dihapus.' };
}

// ============================================================
// ROUTER
// ============================================================

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  try {
    const url = new URL(req.url);
    const params = await readParams(req, url);
    const action = params.action || '';
    const token = params.token || '';

    if (action === 'ping') {
      return ok({ message: 'Pantau Pengadaan Infokom API (Supabase) Ready', timestamp: new Date().toISOString() });
    }
    if (action === 'login') {
      return ok(await handleLogin(params));
    }
    if (action === 'setup_db') {
      return ok({ message: 'Schema dikelola lewat migrasi SQL Supabase. Jalankan supabase db push.' });
    }

    const user = await validateToken(token);
    if (!user) {
      return jsonResponse({ success: false, error: 'Unauthorized: Sesi tidak valid atau telah berakhir. Silakan login kembali.', code: 401 }, 401);
    }

    let data: any;
    switch (action) {
      case 'logout':
        data = await handleLogout(params);
        break;
      case 'validate_token':
        data = { user };
        break;

      // Tickets
      case 'get_tickets':
        data = await getTickets(params, user);
        break;
      case 'get_ticket_detail':
        data = await getTicketDetail(params);
        break;
      case 'create_ticket':
        requireRole(user, ['user', 'admin']);
        data = await createTicket(params, user);
        break;
      case 'review_dokumen':
        requireRole(user, ['pbj', 'admin']);
        data = await reviewDokumen(params, user);
        break;
      case 'update_stage3':
        requireRole(user, ['pbj', 'admin']);
        data = await updateStage3(params, user);
        break;
      case 'update_ticket_items':
        requireRole(user, ['pbj', 'admin']);
        data = await updateTicketItems(params, user);
        break;
      case 'selesai_sp2d':
        requireRole(user, ['pbj', 'admin']);
        data = await selesaiSp2d(params, user);
        break;

      // Dokumen metadata
      case 'register_dokumen':
        requireRole(user, ['user', 'admin', 'pbj']);
        data = await registerDokumen(params, user);
        break;
      case 'get_dokumen':
        data = await getDokumen(params);
        break;
      case 'delete_dokumen':
        requireRole(user, ['user', 'admin', 'pbj']);
        data = await deleteDokumen(params, user, token);
        break;

      // FA Detail & Insight
      case 'get_fa_summary':
        data = await getFaSummary();
        break;
      case 'get_fa_detail':
        data = await getFaDetail(params);
        break;
      case 'save_fa_parsed':
        requireRole(user, ['admin']);
        data = await saveFaParsed(params, user);
        break;
      case 'get_insight':
        data = await getInsight();
        break;

      // Settings
      case 'get_harga_ref':
        data = await getHargaRef();
        break;
      case 'save_harga_ref':
        requireRole(user, ['admin', 'pbj']);
        data = await saveHargaRef(params, user);
        break;
      case 'delete_harga_ref':
        requireRole(user, ['admin', 'pbj']);
        data = await deleteHargaRef(params);
        break;
      case 'get_ai_settings':
        requireRole(user, ['admin']);
        data = await getAiSettings();
        break;
      case 'save_ai_settings':
        requireRole(user, ['admin']);
        data = await saveAiSettings(params);
        break;
      case 'test_ai':
        requireRole(user, ['admin']);
        data = await testAi(params);
        break;
      case 'get_drive_settings':
        requireRole(user, ['admin']);
        data = await getDriveSettings();
        break;
      case 'save_drive_settings':
        requireRole(user, ['admin']);
        data = await saveDriveSettings(params);
        break;
      case 'get_drive_runtime_config':
        data = await getDriveRuntimeConfig();
        break;

      // Users
      case 'get_users':
        requireRole(user, ['admin']);
        data = await getUsers();
        break;
      case 'save_user':
        requireRole(user, ['admin']);
        data = await saveUser(params);
        break;
      case 'delete_user':
        requireRole(user, ['admin']);
        data = await deleteUser(params);
        break;

      default:
        fail('Unknown action: ' + action, 400);
    }

    return ok(data);
  } catch (err) {
    const code = err instanceof ApiError ? err.code : 500;
    const message = err instanceof Error ? err.message : String(err);
    return jsonResponse({ success: false, error: message, code }, code);
  }
});
