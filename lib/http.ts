import { NextResponse } from "next/server";

/** Lỗi nghiệp vụ có status code rõ ràng. */
export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export function jsonOk<T>(data: T, init?: ResponseInit): NextResponse {
  return NextResponse.json(data, init);
}

export function jsonError(
  status: number,
  message: string,
  code?: string,
): NextResponse {
  return NextResponse.json({ error: message, code }, { status });
}

type PgError = { code?: string; message?: string; details?: string };

/** Chuẩn hóa mọi lỗi route thành Response. */
export function handleApiError(err: unknown): NextResponse {
  if (err instanceof ApiError) {
    return jsonError(err.status, err.message, err.code);
  }
  const pg = err as PgError;
  // 23505 = unique_violation (vd: trùng canonical_video_hash)
  if (pg?.code === "23505") {
    return jsonError(409, "Video này đã tồn tại trong hệ thống", "DUPLICATE");
  }
  // 23503 = foreign_key_violation (vd: affiliate/category không tồn tại)
  if (pg?.code === "23503") {
    return jsonError(400, "Tham chiếu không hợp lệ (bản ghi liên kết không tồn tại)", "FK_VIOLATION");
  }
  // 22003 = numeric_value_out_of_range: số vượt cỡ cột (vd % hoa hồng >= 10.000).
  // Lỗi do dữ liệu nhập, không phải lỗi hệ thống — báo rõ để người dùng sửa.
  if (pg?.code === "22003") {
    return jsonError(400, "Có ô số nhập quá lớn, hãy kiểm tra lại giá và % hoa hồng", "NUMBER_TOO_LARGE");
  }
  // Các lỗi RLS / trigger từ Postgres
  if (typeof pg?.message === "string" && pg.message.includes("FORBIDDEN")) {
    return jsonError(403, "Bạn không có quyền thực hiện thao tác này", "FORBIDDEN");
  }
  console.error("[api] Unhandled error:", err);
  // Kèm detail (message gốc) để admin tự chẩn đoán — KHÔNG kèm stack/secret.
  const detail =
    typeof pg?.message === "string" ? pg.message.slice(0, 300) : undefined;
  return NextResponse.json(
    { error: "Lỗi hệ thống, vui lòng thử lại sau", detail },
    { status: 500 },
  );
}

export async function readJson<T>(req: Request): Promise<T> {
  try {
    return (await req.json()) as T;
  } catch {
    throw new ApiError(400, "Body JSON không hợp lệ");
  }
}
