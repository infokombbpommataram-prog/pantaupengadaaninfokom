/**
 * logic.ts - Fungsi murni (tanpa akses jaringan/DB)
 * Dipakai Edge Function dan bisa diuji dengan Node 24.
 */

const PBKDF2_ITERATIONS = 120000;
const PBKDF2_KEY_BYTES = 32;

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

async function derivePbkdf2(password: string, salt: Uint8Array<ArrayBuffer>, iterations: number, keyBytes: number): Promise<Uint8Array> {
  const enc = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    enc.encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    keyMaterial,
    keyBytes * 8
  );
  return new Uint8Array(bits);
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await derivePbkdf2(String(password), salt, PBKDF2_ITERATIONS, PBKDF2_KEY_BYTES);
  return `pbkdf2_sha256$${PBKDF2_ITERATIONS}$${bytesToBase64(salt)}$${bytesToBase64(hash)}`;
}

export function isHashedPassword(stored: string): boolean {
  return typeof stored === 'string' && stored.startsWith('pbkdf2_sha256$');
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  if (!stored) return false;

  if (!isHashedPassword(stored)) {
    // Kompatibilitas sementara untuk password plaintext hasil impor lama.
    // Login sukses akan langsung di-rehash oleh pemanggil.
    return String(password) === String(stored);
  }

  const parts = String(stored).split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2_sha256') return false;
  const iterations = Number(parts[1]);
  if (!Number.isFinite(iterations) || iterations < 1000) return false;

  try {
    const salt = base64ToBytes(parts[2]);
    const expected = base64ToBytes(parts[3]);
    const actual = await derivePbkdf2(String(password), salt, iterations, expected.length);
    return timingSafeEqualBytes(actual, expected);
  } catch (_) {
    return false;
  }
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(value)));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function extractOutputKode(mak: string): string {
  if (!mak) return '';
  const parts = String(mak).split('.');
  for (let i = 0; i < parts.length; i++) {
    if (parts[i] === 'BMB' || parts[i] === 'BDC' || parts[i] === 'BDB') return parts[i];
  }
  return '';
}

export function extractAkunKode(mak: string): string {
  if (!mak) return '';
  const parts = String(mak).split('.');
  return parts[parts.length - 1] || '';
}

/** Format tanggal WIB/UTC+8 (Asia/Makassar, tanpa DST) */
export function makassarParts(date: Date = new Date()): { yyyyMM: string; yyyyMMddHHmm: string; yyyyMMdd: string } {
  const shifted = new Date(date.getTime() + 8 * 60 * 60 * 1000);
  const iso = shifted.toISOString();
  const yyyyMM = iso.slice(0, 7).replace('-', '');
  const yyyyMMdd = iso.slice(0, 10);
  const yyyyMMddHHmm = `${iso.slice(0, 10).replace(/-/g, '')}-${iso.slice(11, 16).replace(':', '')}`;
  return { yyyyMM, yyyyMMddHHmm, yyyyMMdd };
}

export function computeFaSummary(faRows: any[]): any {
  const rows = Array.isArray(faRows) ? faRows : [];
  const summary: any = {
    total_pagu: 0,
    total_realisasi: 0,
    total_sisa: 0,
    persen_realisasi: 0,
    periode: rows.length > 0 ? rows[0].periode : null,
    by_output: {
      BMB: { output_kode: 'BMB', pagu: 0, realisasi: 0, sisa: 0, persen: 0 },
      BDC: { output_kode: 'BDC', pagu: 0, realisasi: 0, sisa: 0, persen: 0 },
      BDB: { output_kode: 'BDB', pagu: 0, realisasi: 0, sisa: 0, persen: 0 }
    },
    by_mak: []
  };

  const makMap: Record<string, any> = {};

  rows.forEach((r) => {
    const pagu = Number(r.pagu) || 0;
    const real = Number(r.realisasi_total) || 0;
    const sisa = Number(r.sisa) || 0;
    const out = r.output_kode;

    summary.total_pagu += pagu;
    summary.total_realisasi += real;
    summary.total_sisa += sisa;

    if (summary.by_output[out]) {
      summary.by_output[out].pagu += pagu;
      summary.by_output[out].realisasi += real;
      summary.by_output[out].sisa += sisa;
    }

    const mak = r.mak_full;
    if (!makMap[mak]) {
      makMap[mak] = {
        mak_full: mak,
        output_kode: out,
        akun_kode: r.akun_kode,
        akun_nama: r.akun_nama,
        pagu: 0,
        realisasi: 0,
        sisa: 0,
        persen: 0,
        items: []
      };
    }
    makMap[mak].pagu += pagu;
    makMap[mak].realisasi += real;
    makMap[mak].sisa += sisa;
    makMap[mak].items.push(r);
  });

  if (summary.total_pagu > 0) {
    summary.persen_realisasi = Number(((summary.total_realisasi / summary.total_pagu) * 100).toFixed(2));
  }

  ['BMB', 'BDC', 'BDB'].forEach((k) => {
    const o = summary.by_output[k];
    o.persen = o.pagu > 0 ? Number(((o.realisasi / o.pagu) * 100).toFixed(2)) : 0;
  });

  Object.keys(makMap).forEach((mak) => {
    const m = makMap[mak];
    m.persen = m.pagu > 0 ? Number(((m.realisasi / m.pagu) * 100).toFixed(2)) : 0;
    summary.by_mak.push(m);
  });

  return summary;
}

export function computeInsight(faData: any, tickets: any[], ticketItems: any[]): any {
  const allTickets = Array.isArray(tickets) ? tickets : [];
  const allItems = Array.isArray(ticketItems) ? ticketItems : [];

  const activeTicketMap: Record<string, any> = {};
  allTickets.forEach((t) => {
    if (t.stage !== 'selesai' && t.stage !== 'ditolak') activeTicketMap[t.id] = t;
  });

  const komitmenPerMak: Record<string, any> = {};
  const komitmenPerOutput: Record<string, number> = { BMB: 0, BDC: 0, BDB: 0 };
  let totalKomitmenAcc = 0;
  let totalUsulanPending = 0;
  let totalKomitmenAktif = 0;

  allItems.forEach((it) => {
    const t = activeTicketMap[it.ticket_id];
    if (!t) return;
    const nilai = Number(it.harga_final) || Number(it.estimasi_harga) || 0;
    const mak = it.mak_full;
    const out = it.output_kode;
    const isAcc = t.stage === 'proses_pengadaan';

    totalKomitmenAktif += nilai;
    if (isAcc) totalKomitmenAcc += nilai;
    else totalUsulanPending += nilai;

    if (komitmenPerOutput[out] !== undefined) komitmenPerOutput[out] += nilai;

    if (!komitmenPerMak[mak]) {
      komitmenPerMak[mak] = { total: 0, acc: 0, usulan: 0, items: [] };
    }
    komitmenPerMak[mak].total += nilai;
    if (isAcc) komitmenPerMak[mak].acc += nilai;
    else komitmenPerMak[mak].usulan += nilai;
    komitmenPerMak[mak].items.push({
      ticket_id: it.ticket_id,
      nama_barang: it.nama_barang,
      nilai: nilai,
      stage: t.stage,
      substatus: t.substatus,
      is_acc: isAcc
    });
  });

  const proyeksiMak = (faData.by_mak || []).map((m: any) => {
    const km = komitmenPerMak[m.mak_full] || { total: 0, acc: 0, usulan: 0, items: [] };
    const realPlusAcc = m.realisasi + km.acc;
    const sisaSetelahAcc = m.sisa - km.acc;
    const proyReal = m.realisasi + km.total;
    const proySisa = m.sisa - km.total;
    const proyPersen = m.pagu > 0 ? Number(((proyReal / m.pagu) * 100).toFixed(2)) : 0;
    return {
      mak_full: m.mak_full,
      output_kode: m.output_kode,
      akun_nama: m.akun_nama,
      pagu: m.pagu,
      realisasi_sekarang: m.realisasi,
      sisa_sekarang: m.sisa,
      persen_sekarang: m.persen,
      komitmen_acc: km.acc,
      usulan_pending: km.usulan,
      realisasi_plus_acc: realPlusAcc,
      sisa_setelah_acc: sisaSetelahAcc,
      komitmen_aktif: km.total,
      proyeksi_realisasi: proyReal,
      proyeksi_sisa: proySisa,
      proyeksi_persen: proyPersen,
      pesanan_aktif: km.items
    };
  });

  const realPlusAccTotal = faData.total_realisasi + totalKomitmenAcc;
  const sisaSetelahAccTotal = faData.total_sisa - totalKomitmenAcc;
  const proyTotalReal = faData.total_realisasi + totalKomitmenAktif;
  const proyTotalSisa = faData.total_sisa - totalKomitmenAktif;
  const proyTotalPersen = faData.total_pagu > 0 ? Number(((proyTotalReal / faData.total_pagu) * 100).toFixed(2)) : 0;

  return {
    periode: faData.periode,
    total_pagu: faData.total_pagu,
    total_realisasi: faData.total_realisasi,
    total_sisa: faData.total_sisa,
    persen_sekarang: faData.persen_realisasi,
    total_komitmen_acc: totalKomitmenAcc,
    total_usulan_pending: totalUsulanPending,
    realisasi_plus_acc: realPlusAccTotal,
    sisa_setelah_acc: sisaSetelahAccTotal,
    total_komitmen_aktif: totalKomitmenAktif,
    proyeksi_realisasi: proyTotalReal,
    proyeksi_sisa: proyTotalSisa,
    proyeksi_persen: proyTotalPersen,
    by_output: faData.by_output,
    komitmen_per_output: komitmenPerOutput,
    proyeksi_per_mak: proyeksiMak
  };
}
