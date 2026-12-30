/**
 * Tạo submission + review job (server-only). Dùng RLS-bound client cho insert
 * submission (created_by = auth.uid()), và service role để tạo review job
 * (bảng job không cho user thường ghi).
 */
import { after } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import {
  resolveAndCanonicalize,
  seedHasVideo,
} from "@/lib/video-intake/duplicate";
import {
  accountSlug,
  vnDateDDMM,
  nextSubId,
} from "@/lib/video-intake/sub-id";
import { ApiError } from "@/lib/http";
import { resolveVideoPlatform } from "@/lib/video-intake/normalize-url";
import { MAX_COMMISSION_PERCENT } from "@/lib/video-intake/labels";
import { writeAuditLog } from "@/lib/audit";
import { appendSubmissionRow, updateSubmissionScores } from "@/lib/sheets";
import {
  SOURCE_TYPE_LABELS,
  FINAL_ACTION_VERDICT,
} from "@/lib/video-intake/labels";
import type { VideoFinalAction } from "@/types/videoReview";
import type { Database } from "@/lib/database.types";
import type { CreateSubmissionInput } from "@/types/videoIntake";

export type CreateSubmissionResult = {
  submissionId: string;
  jobId: string;
};

/**
 * Tạo submission. URL luôn được canonicalize LẠI ở server (không tin client).
 * Trùng canonical_video_hash → 409. Sau insert → tạo review job queued.
 */
export async function createSubmissionWithJob(
  supabase: SupabaseClient<Database>,
  userId: string,
  input: CreateSubmissionInput,
  actor?: { email?: string | null; fullName?: string | null },
): Promise<CreateSubmissionResult & { subId: string }> {
  const productName = (input.product_name ?? "").trim();
  if (!productName) throw new ApiError(400, "Thiếu tên sản phẩm");

  const shopeeUrl = (input.shopee_product_url ?? "").trim();
  if (!shopeeUrl) throw new ApiError(400, "Thiếu link sản phẩm Shopee");

  const price = Number(input.product_price);
  const pct = Number(input.commission_percent);
  if (!Number.isFinite(price) || price < 0) {
    throw new ApiError(400, "Giá sản phẩm không hợp lệ");
  }
  if (!Number.isFinite(pct) || pct < 0 || pct > MAX_COMMISSION_PERCENT) {
    throw new ApiError(
      400,
      `% hoa hồng phải từ 0 đến ${MAX_COMMISSION_PERCENT} (đang nhập ${input.commission_percent})`,
    );
  }

  const rawVideoUrl = (input.original_video_url ?? "").trim();
  // File video đã upload: Storage trả driveWebUrl (driveFileId=null); Drive cũ trả driveFileId.
  const hasUploadedVideo = Boolean(
    input.drive?.driveFileId || input.drive?.driveWebUrl,
  );
  const hasImages = (input.attachments ?? []).some((a) => a?.kind === "image");

  // Cần ÍT NHẤT link video gốc HOẶC file video/ảnh đã upload.
  if (!rawVideoUrl && !hasUploadedVideo && !hasImages) {
    throw new ApiError(400, "Cần link video gốc hoặc file đã tải lên");
  }

  // Canonicalize ở server + resolve link rút gọn (lớp chống trùng quyết định
  // nằm ở DB unique index: video_external_id mạnh nhất, canonical_video_hash dự phòng).
  let canonicalUrl: string | null = null;
  let canonicalHash: string | null = null;
  let externalId: string | null = null;
  if (rawVideoUrl) {
    const c = await resolveAndCanonicalize(rawVideoUrl);
    canonicalUrl = c.canonicalUrl;
    canonicalHash = c.canonicalHash;
    externalId = c.externalId;
  }

  // Chặn nếu video đã có trong kho "đã làm trước đó" (13 sheet lịch sử).
  if (canonicalHash && (await seedHasVideo(externalId, canonicalHash))) {
    throw new ApiError(
      409,
      "Video này đã làm trước đó (có trong danh sách cũ)",
      "DUPLICATE",
    );
  }

  // Sub ID chính thức cấp ở server (không tin client). Dùng admin client để
  // đếm chính xác toàn bộ video của user (vượt RLS), tránh lệch số thứ tự.
  const admin = createSupabaseAdminClient();
  const account = accountSlug(actor?.email, actor?.fullName);
  const dateCompact = vnDateDDMM();
  // Nền tảng thật (ô "Nguồn video"); source_type có thể là drive_upload = chấm theo file.
  const videoPlatform = resolveVideoPlatform(input.video_platform, input.source_type, rawVideoUrl);

  function buildInsert(
    subId: string,
  ): Database["public"]["Tables"]["video_submissions"]["Insert"] {
    return {
      created_by: userId,
      sub_id: subId,
      product_name: productName,
      shopee_product_url: shopeeUrl,
      product_price: price,
      commission_percent: pct,
      category_id: input.category_id || null,
      source_type: input.source_type,
      video_platform: videoPlatform,
      original_video_url: rawVideoUrl || null,
      canonical_video_url: canonicalUrl,
      canonical_video_hash: canonicalHash,
      video_external_id: externalId,
      drive_file_id: input.drive?.driveFileId ?? null,
      drive_file_name: input.drive?.driveFileName ?? null,
      drive_web_url: input.drive?.driveWebUrl ?? null,
      drive_folder_id: input.drive?.driveFolderId ?? null,
      attachments: (input.attachments ??
        []) as Database["public"]["Tables"]["video_submissions"]["Insert"]["attachments"],
      staff_note: (input.staff_note ?? "").trim() || null,
      status: "queued",
    };
  }

  // Insert với retry khi sub_id đụng unique (2 video cùng lúc) — tối đa 5 lần.
  let sub: { id: string } | null = null;
  let subId = "";
  for (let attempt = 0; attempt < 5; attempt++) {
    subId = await nextSubId(admin, userId, account, dateCompact);
    const { data, error: insErr } = await supabase
      .from("video_submissions")
      .insert(buildInsert(subId))
      .select("id")
      .single();

    if (!insErr) {
      sub = data;
      break;
    }
    const code = (insErr as { code?: string; message?: string }).code;
    const msg = (insErr as { message?: string }).message ?? "";
    // trùng video (theo ID gốc HOẶC canonical hash) -> báo duplicate ngay (không retry)
    if (
      code === "23505" &&
      (msg.includes("canonical") || msg.includes("external_id"))
    ) {
      throw new ApiError(409, "Video này đã tồn tại trong hệ thống", "DUPLICATE");
    }
    // trùng sub_id -> retry với số kế tiếp
    if (code === "23505") continue;
    throw insErr;
  }
  if (!sub) {
    throw new ApiError(409, "Không cấp được Sub ID, vui lòng thử lại", "SUBID_RACE");
  }

  // Tạo review job bằng service role (user thường không có quyền INSERT job).
  const { data: job, error: jobErr } = await admin
    .from("video_review_jobs")
    .insert({
      video_submission_id: sub.id,
      status: "queued",
      stage: "queued",
      raw_params: { source_type: input.source_type },
    })
    .select("id")
    .single();

  if (jobErr) {
    // rollback submission để không để lại submission mồ côi không có job
    await admin.from("video_submissions").delete().eq("id", sub.id);
    throw jobErr;
  }

  const submissionId = sub.id;
  const jobId = job.id;
  const date = sheetDate();

  // Audit + Google Sheet chạy SAU khi đã trả kết quả cho nhân viên: ghi Sheet
  // mất ~2,7s (p90 ~3,9s) và không ảnh hưởng tới việc video đã được lưu.
  // Phải truyền PROMISE (không phải callback): dạng callback chờ sự kiện
  // 'close' của response, nếu nhân viên đã đóng tab / rớt mạng trước dòng này
  // thì sự kiện đã qua và việc ghi Sheet + audit âm thầm không bao giờ chạy.
  after(
    recordSubmissionSideEffects({
      userId,
      submissionId,
      jobId,
      subId,
      date,
      productName,
      shopeeUrl,
      price,
      pct,
      rawVideoUrl,
      account,
      input,
      actor,
    }).catch((e) => console.error("[submission] side effects failed", subId, e)),
  );

  return { submissionId, jobId, subId };
}

async function recordSubmissionSideEffects(p: {
  userId: string;
  submissionId: string;
  jobId: string;
  subId: string;
  date: string;
  productName: string;
  shopeeUrl: string;
  price: number;
  pct: number;
  rawVideoUrl: string;
  account: string;
  input: CreateSubmissionInput;
  actor?: { email?: string | null; fullName?: string | null };
}): Promise<void> {
  const { userId, subId, input, actor, price, pct } = p;
  const admin = createSupabaseAdminClient();
  await writeAuditLog({
    actorId: userId,
    action: "submission.create",
    entityType: "video_submission",
    entityId: p.submissionId,
    after: {
      sub_id: subId,
      source_type: input.source_type,
      video_platform: resolveVideoPlatform(input.video_platform, input.source_type, p.rawVideoUrl),
      status: "queued",
    },
  });
  await writeAuditLog({
    actorId: userId,
    action: "review_job.create",
    entityType: "video_review_job",
    entityId: p.jobId,
    after: { video_submission_id: p.submissionId },
  });

  // Ghi 1 dòng vào Google Sheet (best-effort: lỗi không ảnh hưởng submission).
  try {
    let categoryName = "";
    if (input.category_id) {
      const { data: cat } = await admin
        .from("product_categories")
        .select("name")
        .eq("id", input.category_id)
        .maybeSingle();
      categoryName = cat?.name ?? "";
    }
    const fileUrl =
      input.drive?.driveWebUrl ??
      (input.attachments ?? []).find((a) => a?.kind === "video")?.web_url ??
      "";
    const r = await appendSubmissionRow({
      subId,
      productName: p.productName,
      date: p.date,
      employee: actor?.fullName || actor?.email || p.account,
      shopeeUrl: p.shopeeUrl,
      price,
      commissionPercent: pct,
      estimatedCommission: Math.round((price * pct) / 100) / 1, // = price*pct/100
      category: categoryName,
      // Nền tảng thật (TikTok/Facebook…), không phải "Drive upload" của chế độ chấm theo file.
      source: SOURCE_TYPE_LABELS[
        resolveVideoPlatform(input.video_platform, input.source_type, p.rawVideoUrl)
      ],
      videoUrl: p.rawVideoUrl,
      fileUrl,
      status: "Chờ chấm",
      staffNote: input.staff_note,
    });
    await writeAuditLog({
      actorId: userId,
      action: r.ok ? "sheet.append_ok" : "sheet.append_failed",
      entityType: "video_submission",
      entityId: p.submissionId,
      after: {
        sub_id: subId,
        error: r.error ?? null,
        range: r.range ?? null,
        ...(r.warning ? { warning: r.warning } : {}),
      },
    });

    // Nếu nhân viên đã chấm điểm thử trước khi gửi -> ghi LUÔN điểm + kết luận
    // vào Sheet (các cột điểm theo tên tiêu đề), khỏi chờ worker chạy.
    if (r.ok && input.preview_scores) {
      const ps = input.preview_scores;
      const action = ps.final_action as VideoFinalAction;
      const verdict =
        FINAL_ACTION_VERDICT[action]?.headline ?? ps.final_action;
      const sr = await updateSubmissionScores(subId, {
        status: "Đã chấm (thử)",
        creative: Math.round(ps.creative_score),
        policy: Math.round(ps.policy_safety_score),
        copyright: Math.round(ps.copyright_safety_score),
        finalScore: Math.round(ps.final_score),
        verdict,
      });
      await writeAuditLog({
        actorId: userId,
        action: sr.ok ? "sheet.scores_ok" : "sheet.scores_failed",
        entityType: "video_submission",
        entityId: p.submissionId,
        after: { sub_id: subId, error: sr.error ?? null },
      });
    }
  } catch {
    // tuyệt đối không làm fail submit vì lỗi Sheet
  }
}

/** Ngày dd/MM/yyyy theo giờ VN cho cột Sheet. */
function sheetDate(): string {
  return new Intl.DateTimeFormat("vi-VN", {
    timeZone: "Asia/Ho_Chi_Minh",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(new Date());
}
