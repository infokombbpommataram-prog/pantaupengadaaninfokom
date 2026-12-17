-- Pantau Pengadaan Infokom - Supabase schema
-- Semua akses dari frontend lewat Edge Function `api` (service_role).
-- RLS aktif tanpa policy => anon/authenticated tidak bisa baca/tulis langsung.

create table if not exists public.users (
  username text primary key,
  password text not null,
  role text not null default 'user',
  nama text not null default '',
  unit text not null default '',
  active boolean not null default true
);

create table if not exists public.fa_detail (
  id bigint generated always as identity primary key,
  upload_id text not null default '',
  periode date,
  output_kode text not null default '',
  mak_full text not null default '',
  program text not null default '',
  kegiatan text not null default '',
  output text not null default '',
  komponen text not null default '',
  subkomponen text not null default '',
  akun_kode text not null default '',
  akun_nama text not null default '',
  item_no text not null default '',
  item_nama text not null default '',
  pagu numeric not null default 0,
  realisasi_lalu numeric not null default 0,
  realisasi_ini numeric not null default 0,
  realisasi_total numeric not null default 0,
  sisa numeric not null default 0,
  persen numeric not null default 0
);

create table if not exists public.fa_detail_backup (
  id bigint generated always as identity primary key,
  upload_id text not null default '',
  periode date,
  output_kode text not null default '',
  mak_full text not null default '',
  program text not null default '',
  kegiatan text not null default '',
  output text not null default '',
  komponen text not null default '',
  subkomponen text not null default '',
  akun_kode text not null default '',
  akun_nama text not null default '',
  item_no text not null default '',
  item_nama text not null default '',
  pagu numeric not null default 0,
  realisasi_lalu numeric not null default 0,
  realisasi_ini numeric not null default 0,
  realisasi_total numeric not null default 0,
  sisa numeric not null default 0,
  persen numeric not null default 0
);

create table if not exists public.tickets (
  id text primary key,
  stage text not null default 'permintaan_diusulkan',
  substatus text not null default '',
  nodin_nomor text not null default '',
  nodin_tanggal date,
  perihal text not null default '',
  pemohon_nama text not null default '',
  pemohon_unit text not null default '',
  total_estimasi numeric not null default 0,
  total_final numeric not null default 0,
  nilai_sp2d numeric not null default 0,
  nomor_sp2d text not null default '',
  tanggal_sp2d date,
  vendor text not null default '',
  created_by text not null default '',
  created_at timestamptz,
  updated_by text not null default '',
  updated_at timestamptz,
  catatan_pbj text not null default '',
  catatan_tolak text not null default ''
);

create table if not exists public.ticket_items (
  id text primary key,
  ticket_id text not null references public.tickets(id) on delete cascade,
  nama_barang text not null default '',
  spesifikasi text not null default '',
  jumlah numeric not null default 1,
  satuan text not null default 'pcs',
  mak_full text not null default '',
  output_kode text not null default '',
  akun_kode text not null default '',
  estimasi_harga numeric not null default 0,
  harga_final numeric not null default 0,
  keterangan text not null default ''
);

create table if not exists public.ticket_dokumen (
  id text primary key,
  ticket_id text not null references public.tickets(id) on delete cascade,
  jenis text not null default '',
  stage_upload text not null default '',
  filename text not null default '',
  gdrive_file_id text not null default '',
  gdrive_url text not null default '',
  gdrive_view_url text not null default '',
  mime_type text not null default 'application/pdf',
  file_size_kb numeric not null default 0,
  uploaded_by text not null default '',
  uploaded_at timestamptz
);

create table if not exists public.ticket_history (
  id bigint generated always as identity primary key,
  ticket_id text not null references public.tickets(id) on delete cascade,
  stage_lama text not null default '',
  stage_baru text not null default '',
  substatus text not null default '',
  keterangan text not null default '',
  updated_by text not null default '',
  updated_at timestamptz
);

create table if not exists public.sessions (
  token text primary key,
  username text not null,
  role text not null,
  nama text not null default '',
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);

create table if not exists public.harga_referensi (
  id text primary key,
  kategori text not null default 'Cetak',
  nama_item text not null default '',
  satuan text not null default 'pcs',
  harga numeric not null default 0,
  keterangan text not null default '',
  updated_by text not null default '',
  updated_at timestamptz
);

create table if not exists public.ai_settings (
  key text primary key,
  value text not null default ''
);

create index if not exists idx_tickets_created_at on public.tickets (created_at desc);
create index if not exists idx_tickets_stage on public.tickets (stage);
create index if not exists idx_ticket_items_ticket_id on public.ticket_items (ticket_id);
create index if not exists idx_ticket_dokumen_ticket_id on public.ticket_dokumen (ticket_id);
create index if not exists idx_ticket_history_ticket_id on public.ticket_history (ticket_id);
create index if not exists idx_fa_detail_output on public.fa_detail (output_kode);
create index if not exists idx_fa_detail_mak on public.fa_detail (mak_full);
create index if not exists idx_fa_detail_upload on public.fa_detail (upload_id);
create index if not exists idx_sessions_expires_at on public.sessions (expires_at);

-- Security: aktifkan RLS tanpa policy, cabut akses anon/authenticated.
-- Edge Function memakai service_role yang melewati RLS.
alter table public.users enable row level security;
alter table public.fa_detail enable row level security;
alter table public.fa_detail_backup enable row level security;
alter table public.tickets enable row level security;
alter table public.ticket_items enable row level security;
alter table public.ticket_dokumen enable row level security;
alter table public.ticket_history enable row level security;
alter table public.sessions enable row level security;
alter table public.harga_referensi enable row level security;
alter table public.ai_settings enable row level security;

revoke all on table
  public.users,
  public.fa_detail,
  public.fa_detail_backup,
  public.tickets,
  public.ticket_items,
  public.ticket_dokumen,
  public.ticket_history,
  public.sessions,
  public.harga_referensi,
  public.ai_settings
from anon, authenticated;

-- Edge Function memakai service_role; pastikan akses tabel + sequence identity tersedia.
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;

-- RPC atomik: backup isi fa_detail lama -> ganti dengan batch baru.
-- Dipanggil Edge Function (service_role) saat import FA Detail.
create or replace function public.replace_fa_detail(
  p_upload_id text,
  p_periode date,
  p_rows jsonb
) returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer;
begin
  delete from public.fa_detail_backup;

  insert into public.fa_detail_backup (
    upload_id, periode, output_kode, mak_full, program, kegiatan, output,
    komponen, subkomponen, akun_kode, akun_nama, item_no, item_nama,
    pagu, realisasi_lalu, realisasi_ini, realisasi_total, sisa, persen
  )
  select
    upload_id, periode, output_kode, mak_full, program, kegiatan, output,
    komponen, subkomponen, akun_kode, akun_nama, item_no, item_nama,
    pagu, realisasi_lalu, realisasi_ini, realisasi_total, sisa, persen
  from public.fa_detail;

  delete from public.fa_detail;

  insert into public.fa_detail (
    upload_id, periode, output_kode, mak_full, program, kegiatan, output,
    komponen, subkomponen, akun_kode, akun_nama, item_no, item_nama,
    pagu, realisasi_lalu, realisasi_ini, realisasi_total, sisa, persen
  )
  select
    p_upload_id,
    p_periode,
    coalesce(r.output_kode, ''),
    coalesce(r.mak_full, ''),
    coalesce(r.program, 'DR.3165'),
    coalesce(r.kegiatan, ''),
    coalesce(r.output, ''),
    coalesce(r.komponen, ''),
    coalesce(r.subkomponen, ''),
    coalesce(r.akun_kode, ''),
    coalesce(r.akun_nama, ''),
    coalesce(r.item_no, ''),
    coalesce(r.item_nama, ''),
    coalesce(r.pagu, 0),
    coalesce(r.realisasi_lalu, 0),
    coalesce(r.realisasi_ini, 0),
    coalesce(r.realisasi_total, coalesce(r.realisasi_lalu, 0) + coalesce(r.realisasi_ini, 0)),
    coalesce(r.sisa, coalesce(r.pagu, 0) - coalesce(r.realisasi_total, coalesce(r.realisasi_lalu, 0) + coalesce(r.realisasi_ini, 0))),
    coalesce(r.persen, 0)
  from jsonb_to_recordset(coalesce(p_rows, '[]'::jsonb)) as r(
    output_kode text,
    mak_full text,
    program text,
    kegiatan text,
    output text,
    komponen text,
    subkomponen text,
    akun_kode text,
    akun_nama text,
    item_no text,
    item_nama text,
    pagu numeric,
    realisasi_lalu numeric,
    realisasi_ini numeric,
    realisasi_total numeric,
    sisa numeric,
    persen numeric
  );

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function public.replace_fa_detail(text, date, jsonb) from public, anon, authenticated;
grant execute on function public.replace_fa_detail(text, date, jsonb) to service_role;
