-- 076: video_platform_of() khớp hẳn JS resolveVideoPlatform() ở các link lạ
-- (review 074): JS String.trim() bỏ mọi khoảng trắng (tab, xuống dòng, NBSP,
-- BOM…), trình phân tích URL bỏ \t \n \r ở mọi vị trí, coi "\" như "/" và bỏ
-- qua "/" thừa sau "https:". Chỉ tách scheme khi link bắt đầu bằng
-- http(s):// (JS thêm "https://" phía trước mọi link khác).
-- Kết quả với dữ liệu hiện có không đổi (đã đối chiếu toàn bảng).

create or replace function public.video_platform_of(
  p_source public.video_source_type,
  p_url text
) returns public.video_source_type
language sql
immutable
set search_path = ''
as $$
  with t as (
    select regexp_replace(
             coalesce(p_url, ''),
             '^[ \t\n\v\f\r\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+|[ \t\n\v\f\r\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+$',
             '', 'g') as t
  ), u as (
    select t, regexp_replace(t, '[\t\n\r]', '', 'g') as url from t
  ), r as (
    select t, case when url ~* '^https?://' then regexp_replace(url, '^[A-Za-z]+:', '') else url end as rest
    from u
  ), h as (
    select t,
      regexp_replace(regexp_replace(regexp_replace(regexp_replace(
        lower(coalesce(substring(rest from '^[/\\]*([^/\\?#]*)'), '')),
        '^.*@', ''), ':.*$', ''), '^www\.', ''), '^m\.', '') as host
    from r
  )
  select case
    when p_source is not null and p_source <> 'drive_upload' then p_source
    when t = '' then 'drive_upload'
    when host = 'youtu.be' or host like '%.youtu.be' or host like '%youtube.com%' then 'youtube_url'
    when host like '%tiktok.com%' then 'tiktok_url'
    when host like '%facebook.com%' or host = 'fb.watch' or host like '%.fb.watch'
      or host like '%fb.com%' then 'facebook_url'
    when t ~* '(tiktok\.|tikt)' then 'tiktok_url'
    when t ~* '(facebook\.|fb\.watch)' then 'facebook_url'
    else 'other_url'
  end::public.video_source_type
  from h
$$;
