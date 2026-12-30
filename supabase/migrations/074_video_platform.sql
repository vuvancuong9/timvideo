-- 074: Nền tảng video (TikTok / Facebook / YouTube / Khác) tách khỏi source_type.
--
-- source_type = 'drive_upload' KHÔNG phải nền tảng: form tự đặt giá trị này khi
-- chọn "Chấm điểm dựa trên: File video tải lên" (mặc định) để worker chấm theo
-- file. Vì vậy ~92% video hiện "Drive upload" dù link gốc là TikTok. Cột mới
-- video_platform giữ nền tảng thật để web hiển thị / lọc; source_type giữ
-- nguyên ý nghĩa cũ (worker, chống trùng không đổi).
--
-- video_platform_of() phải khớp resolveVideoPlatform()/detectVideoPlatform() ở
-- lib/video-intake/normalize-url.ts (nhận diện theo host, link gõ lỗi tiền tố
-- như "ttps://vt.tiktok.com" vẫn tính TikTok/Facebook).

-- Không chờ khoá quá lâu (tránh làm các truy vấn web xếp hàng sau ALTER).
set local lock_timeout = '5s';

alter table public.video_submissions
  add column if not exists video_platform public.video_source_type;

comment on column public.video_submissions.video_platform is
  'Nền tảng video gốc (ô "Nguồn video"). Khác source_type: chấm theo FILE thì source_type luôn là drive_upload.';

create or replace function public.video_platform_of(
  p_source public.video_source_type,
  p_url text
) returns public.video_source_type
language sql
immutable
set search_path = ''
as $$
  select case
    when p_source is not null and p_source <> 'drive_upload' then p_source
    when nullif(btrim(coalesce(p_url, '')), '') is null then 'drive_upload'::public.video_source_type
    else (
      select case
        when host = 'youtu.be' or host like '%.youtu.be' or host like '%youtube.com%' then 'youtube_url'
        when host like '%tiktok.com%' then 'tiktok_url'
        when host like '%facebook.com%' or host = 'fb.watch' or host like '%.fb.watch'
          or host like '%fb.com%' then 'facebook_url'
        when p_url ~* '(tiktok\.|tikt)' then 'tiktok_url'
        when p_url ~* '(facebook\.|fb\.watch)' then 'facebook_url'
        else 'other_url'
      end::public.video_source_type
      from (
        select regexp_replace(regexp_replace(h, '^www\.', ''), '^m\.', '') as host
        from (
          select regexp_replace(regexp_replace(
                   lower(coalesce(substring(btrim(p_url) from '^(?:[hH][tT][tT][pP][sS]?://)?([^/?#]*)'), '')),
                   '^.*@', ''), ':.*$', '') as h
        ) raw
      ) n
    )
  end
$$;

-- Tự điền khi INSERT không gửi video_platform; khi đổi link / source_type mà
-- không đổi video_platform thì tính lại theo link mới.
create or replace function public.set_video_platform()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if new.video_platform is null then
      new.video_platform := public.video_platform_of(new.source_type, new.original_video_url);
    end if;
  elsif new.video_platform is not distinct from old.video_platform
    and (new.original_video_url is distinct from old.original_video_url
         or new.source_type is distinct from old.source_type) then
    new.video_platform := public.video_platform_of(new.source_type, new.original_video_url);
  end if;
  return new;
end
$$;

drop trigger if exists trg_set_video_platform on public.video_submissions;
create trigger trg_set_video_platform
  before insert or update of original_video_url, source_type, video_platform
  on public.video_submissions
  for each row execute function public.set_video_platform();
