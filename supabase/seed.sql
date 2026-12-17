-- Seed awal (opsional, idempotent).
-- Password default: "adaptif 2025" (hash PBKDF2-SHA256).

insert into public.users (username, password, role, nama, unit, active)
values
  ('admin', 'pbkdf2_sha256$120000$zoh5ceK1EtO71LbAx4o4HQ==$/rUDE8QHSai+U6ScIs4AnPhkzTJXDaFrqA1fn2Uaqd0=', 'admin', 'Administrator', 'Tata Usaha / Infokom', true),
  ('user',  'pbkdf2_sha256$120000$zoh5ceK1EtO71LbAx4o4HQ==$/rUDE8QHSai+U6ScIs4AnPhkzTJXDaFrqA1fn2Uaqd0=', 'user', 'Staff Infokom', 'Tim Infokom', true),
  ('pbj',   'pbkdf2_sha256$120000$zoh5ceK1EtO71LbAx4o4HQ==$/rUDE8QHSai+U6ScIs4AnPhkzTJXDaFrqA1fn2Uaqd0=', 'pbj', 'Petugas PBJ', 'Unit Pengadaan (PBJ)', true)
on conflict (username) do nothing;

insert into public.harga_referensi (id, kategori, nama_item, satuan, harga, keterangan, updated_by, updated_at)
values
  ('HR-001', 'Cetak', 'Spanduk', 'm2', 55000, 'Harga rata-rata vendor lokal per m2', 'admin', now()),
  ('HR-002', 'Cetak', 'Baliho', 'm2', 65000, 'Cetak baliho outdoor per m2', 'admin', now()),
  ('HR-003', 'Cetak', 'Poster A3', 'lembar', 12000, 'Art paper 260gr per lembar', 'admin', now()),
  ('HR-004', 'Cetak', 'Poster A2', 'lembar', 18000, 'Art paper 260gr per lembar', 'admin', now()),
  ('HR-005', 'Display', 'X-Banner', 'pcs', 120000, 'Cetak + tiang X-Banner 60x160cm', 'admin', now()),
  ('HR-006', 'Cetak', 'Brosur A5', 'paket', 85000, 'Per 100 lembar bolak-balik', 'admin', now()),
  ('HR-007', 'Cetak', 'Stiker A4', 'lembar', 15000, 'Stiker vinyl anti air', 'admin', now()),
  ('HR-008', 'Perlengkapan', 'Bingkai A3', 'pcs', 480000, 'Bingkai A3 + cetak sertifikat', 'admin', now()),
  ('HR-009', 'Cetak', 'Sertifikat', 'pcs', 25000, 'Cetak sertifikat kertas linen/concord', 'admin', now())
on conflict (id) do nothing;

insert into public.ai_settings (key, value)
values
  ('ai_endpoint', 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions'),
  ('ai_model', 'gemini-2.5-flash'),
  ('ai_api_key', ''),
  ('ai_last_test', ''),
  ('ai_last_test_status', ''),
  ('drive_root_folder_id', '')
on conflict (key) do nothing;
