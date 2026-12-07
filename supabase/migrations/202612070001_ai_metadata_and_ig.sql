-- Run once in Supabase Dashboard → SQL Editor
-- Safely adds AI Director/Model tracking + Instagram columns (100% backwards-compatible)

alter table public.jobs
  add column if not exists llm_provider text,
  add column if not exists llm_model text,
  add column if not exists cinematic_model text,
  add column if not exists publish_to_youtube boolean not null default true,
  add column if not exists publish_to_instagram boolean not null default false,
  add column if not exists instagram_media_id text,
  add column if not exists instagram_url text,
  add column if not exists instagram_status text,
  add column if not exists instagram_caption text,
  add column if not exists instagram_error text,
  add column if not exists instagram_share_to_feed boolean not null default true,
  add column if not exists instagram_comment_enabled boolean not null default true;

create index if not exists jobs_instagram_media_id_idx
  on public.jobs (instagram_media_id)
  where instagram_media_id is not null;

notify pgrst, 'reload schema';
