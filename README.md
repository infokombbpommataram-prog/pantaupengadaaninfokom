# Pantau Pengadaan Infokom

Web app monitoring proses pesanan pengadaan, realisasi anggaran MAK (`BMB`, `BDC`, `BDB`), dan proyeksi ketersediaan dana.

**Arsitektur baru (Opsi A - Hybrid):**
- **Frontend:** static HTML/JS, deploy ke Cloudflare Pages.
- **Database + API data:** Supabase PostgreSQL + Edge Function `api`.
- **File dokumen:** tetap di Google Drive lewat GAS Drive Adapter (hanya upload/hapus/cek folder).
- **Auth aplikasi:** custom login di Edge Function (password di-hash PBKDF2-SHA256, token sesi di-hash SHA-256).

> Folder `google-apps-script/` berisi backend lama (Sheets + GAS). Simpan sebagai arsip/rollback, jangan dipakai setelah cutover.

---

## 1. Setup Supabase (project: `quqxpslzettikgghcrpu`)

### a. Jalankan schema
Cara cepat lewat Dashboard → **SQL Editor**: paste isi `supabase/migrations/20261217000000_init.sql`, lalu run.
Untuk database baru, jalankan juga `supabase/seed.sql` (user default `admin/user/pbj` password `adaptif 2025` + 9 harga referensi).

Atau lewat CLI:
```bash
npx supabase login
npx supabase link --project-ref quqxpslzettikgghcrpu
npx supabase db push
```
Opsional seed: paste `supabase/seed.sql` di SQL Editor.

### b. Deploy Edge Function `api`
```bash
npx supabase functions deploy api --project-ref quqxpslzettikgghcrpu --no-verify-jwt
```
`verify_jwt=false` karena autentikasi memakai token aplikasi sendiri (bukan Supabase Auth).

Secret opsional di Edge Functions:
- `ALLOWED_ORIGIN` = `https://domain-anda.pages.dev` (default `*`, lebih aman diisi domain produksi).
- `DRIVE_ADAPTER_URL` = URL Web App GAS Drive Adapter `/exec`, dipakai saat `delete_dokumen` untuk men-trash file Drive.

Endpoint API: `https://quqxpslzettikgghcrpu.supabase.co/functions/v1/api`

### c. Ambil Anon/Publishable Key
Dashboard → **Project Settings → API** → copy **anon/publishable key**.
Isi di `js/config.js` (`SUPABASE_ANON_KEY`) atau lewat menu **Konfigurasi URL Server** di halaman Login.
**Jangan pernah memakai `service_role` key di frontend.**

---

## 2. Deploy GAS Drive Adapter

1. Buat project Apps Script baru, paste `google-apps-script-drive-adapter/Code.gs` (dan `appsscript.json` jika diperlukan).
2. **Project Settings → Script Properties**, tambahkan:
   - `SUPABASE_API_URL` = `https://quqxpslzettikgghcrpu.supabase.co/functions/v1/api`
   - `SUPABASE_ANON_KEY` = anon/publishable key project (opsional, untuk header gateway jika diperlukan)
3. **Deploy → New deployment → Web app**:
   - Execute as: **Me**
   - Who has access: **Anyone**
4. Copy URL `/exec` ke `CONFIG.GAS_URL` di `js/config.js` atau menu **Konfigurasi URL Server**.

Admin juga perlu mengisi **Folder Root Google Drive** di menu **Pengaturan AI & Drive** (setting tersimpan di Supabase `ai_settings`).

---

## 3. Migrasi Data Google Sheets → Supabase

Data lama di Spreadsheet tidak diubah (aman untuk rollback).

1. Di project Apps Script **lama** (yang terhubung ke Spreadsheet), tambahkan file `google-apps-script/Migration.gs`, jalankan fungsi **`exportAllSheetsToDrive`**.
   - Akan dibuat folder `pantau-migration-YYYYMMDD-HHmm` berisi CSV semua sheet.
2. Download semua CSV ke folder lokal `migration-data/` (nama file: `users.csv`, `tickets.csv`, `ticket_items.csv`, `ticket_dokumen.csv`, `ticket_history.csv`, `fa_detail.csv`, `fa_detail_backup.csv`, `harga_referensi.csv`, `ai_settings.csv`).
3. Jalankan importer (butuh **service_role key**, simpan hanya di environment lokal):
   ```powershell
   $env:SUPABASE_URL="https://quqxpslzettikgghcrpu.supabase.co"
   $env:SUPABASE_SERVICE_ROLE_KEY="<service_role_key>"
   node scripts/import-to-supabase.mjs
   ```
   Opsi lain: `--data-dir <folder>`, atau `--seed-only` untuk mengisi data awal tanpa CSV.

Yang dilakukan script:
- Membersihkan tabel target, mengimpor CSV sesuai relasi (tickets → items → dokumen → history).
- Password plaintext lama otomatis di-hash PBKDF2-SHA256.
- Baris kosong/tidak valid dilewati; angka & tanggal dinormalisasi.
- Sesi lama tidak diimpor (semua user login ulang).
- Jika kosong, otomatis mengisi seed default (users/harga/ai_settings).

---

## 4. Cutover Frontend

1. Isi di `js/config.js`:
   - `API_URL` = `https://quqxpslzettikgghcrpu.supabase.co/functions/v1/api`
   - `SUPABASE_ANON_KEY` = anon/publishable key project
   - `GAS_URL` = URL GAS Drive Adapter `/exec`
2. Deploy ke Cloudflare Pages (git push ke `main`).
3. Skenario uji minimal:
   - Login `admin`, `user`, `pbj`.
   - Dashboard & halaman Anggaran (angka cocok dengan Sheets).
   - Buat ticket baru → upload Nodin/Desain/SPB → auto pindah `data_usulan_lengkap`.
   - Review ACC/tolak, edit harga Stage 3, SP2D.
   - Upload FA Detail (admin) → cek backup `fa_detail_backup` dan `mismatch_maks`.
   - Pengaturan AI & Drive (test folder Drive).
   - Manajemen user.

## Catatan Free Tier Supabase
- Database 500 MB, egress 5 GB/bulan, 2 project aktif.
- Project **pause setelah ±7 hari tanpa aktivitas**. Pastikan ada akses rutin, atau siapkan keep-alive; untuk aplikasi yang wajib selalu hidup tanpa intervensi, pertimbangkan plan berbayar.
- Backup: siapkan export berkala karena free tier tidak punya jaminan SLA/PITR.
