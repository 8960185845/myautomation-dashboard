alter table public.admin_login_otps add column if not exists device_hash text;
alter table public.admin_login_otps add column if not exists ip_masked text;
alter table public.admin_login_otps add column if not exists device_metadata jsonb not null default '{}'::jsonb;
create index if not exists admin_login_otps_device_idx on public.admin_login_otps(device_hash, created_at desc);

alter table public.admin_sessions add column if not exists device_hash text;
alter table public.admin_sessions add column if not exists requester_hash text;
alter table public.admin_sessions add column if not exists ip_masked text;
alter table public.admin_sessions add column if not exists device_metadata jsonb not null default '{}'::jsonb;

update public.app_settings
set settings = jsonb_build_object('llm_provider','gemini','tts_provider','local') || settings,
    updated_at = now()
where id = 'default';
