-- 075: Điền video_platform cho video cũ rồi đặt NOT NULL + index.
--
-- session_replication_role = replica: bỏ qua trigger trong transaction này để
-- KHÔNG đụng updated_at (trigger enforce_video_submission_update đặt now())
-- và không chặn vì không có JWT.
-- Video gửi sau commit da5ac02 có lựa chọn ô "Nguồn video" của nhân viên trong
-- audit submission.create (after_data.video_platform) → ưu tiên giá trị đó để
-- khớp cột "Nguồn" đã ghi lên Google Sheet.

-- Không chờ khoá quá lâu (tránh làm các truy vấn web xếp hàng sau ALTER).
set local lock_timeout = '5s';

set local session_replication_role = replica;

update public.video_submissions s
set video_platform = (a.after_data ->> 'video_platform')::public.video_source_type
from public.audit_logs a
where a.action = 'submission.create'
  and a.entity_id = s.id
  and a.after_data ->> 'video_platform' in
      ('tiktok_url', 'facebook_url', 'youtube_url', 'drive_upload', 'other_url')
  and s.video_platform is distinct from (a.after_data ->> 'video_platform')::public.video_source_type;

update public.video_submissions
set video_platform = public.video_platform_of(source_type, original_video_url)
where video_platform is null;

set local session_replication_role = origin;

alter table public.video_submissions alter column video_platform set not null;

create index if not exists idx_video_submissions_platform_created_at
  on public.video_submissions (video_platform, created_at desc);
