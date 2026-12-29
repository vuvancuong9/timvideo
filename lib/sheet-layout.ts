/**
 * Bố cục cột Google Sheet — logic THUẦN (không gọi API) để test được.
 *
 * Nguyên tắc: KHÔNG BAO GIỜ ghi theo vị trí cột cố định. Mỗi trường được ghi
 * vào đúng cột có tiêu đề tương ứng ở dòng tiêu đề, nên người dùng / tool khác
 * (BVP worker) chèn, xoá, đổi thứ tự cột cũng không làm dữ liệu lệch cột.
 */

export type SheetFieldKey =
  | "subId"
  | "productName"
  | "date"
  | "employee"
  | "shopeeUrl"
  | "price"
  | "commissionPercent"
  | "estimatedCommission"
  | "category"
  | "source"
  | "videoUrl"
  | "fileUrl"
  | "status"
  | "salesScore"
  | "policy"
  | "copyright"
  | "finalScore"
  | "verdict"
  | "staffNote";

export type SheetField = {
  key: SheetFieldKey;
  header: string;
  /** Tên cũ / biến thể vẫn được nhận là cùng cột (so khớp sau khi chuẩn hoá). */
  aliases?: string[];
};

/**
 * Thứ tự chuẩn A..S khi tạo sheet MỚI. Sheet đang dùng thì theo tiêu đề thật
 * (tab DATA: A..R của app, S/T/U của BVP, V "Ghi chú nhân viên").
 */
export const SHEET_FIELDS: SheetField[] = [
  { key: "subId", header: "Sub ID", aliases: ["SubID", "Sub_ID"] },
  { key: "productName", header: "Tên sản phẩm", aliases: ["Ten san pham"] },
  { key: "date", header: "Ngày", aliases: ["Ngay"] },
  { key: "employee", header: "Nhân viên", aliases: ["Nhan vien"] },
  { key: "shopeeUrl", header: "Link Shopee" },
  { key: "price", header: "Giá", aliases: ["Gia"] },
  { key: "commissionPercent", header: "% Hoa hồng", aliases: ["% Hoa hong", "Hoa hồng %"] },
  { key: "estimatedCommission", header: "HH dự kiến", aliases: ["HH du kien", "Hoa hồng dự kiến"] },
  { key: "category", header: "Danh mục", aliases: ["Danh muc"] },
  { key: "source", header: "Nguồn", aliases: ["Nguon"] },
  { key: "videoUrl", header: "Link video gốc", aliases: ["Link video goc"] },
  { key: "fileUrl", header: "File video" },
  { key: "status", header: "Trạng thái", aliases: ["Trang thai"] },
  { key: "salesScore", header: "Điểm bán hàng", aliases: ["Diem ban hang"] },
  { key: "policy", header: "An toàn chính sách", aliases: ["An toan chinh sach"] },
  { key: "copyright", header: "An toàn bản quyền", aliases: ["An toan ban quyen"] },
  { key: "finalScore", header: "Điểm tổng", aliases: ["Diem tong"] },
  { key: "verdict", header: "Kết luận", aliases: ["Ket luan"] },
  // Không nhận "Ghi chú" trơn: người dùng có thể có cột ghi chú riêng.
  { key: "staffNote", header: "Ghi chú nhân viên", aliases: ["Ghi chu nhan vien"] },
];

export const SHEET_HEADER: string[] = SHEET_FIELDS.map((f) => f.header);

/** Chuẩn hoá tiêu đề để so khớp: NFC, bỏ khoảng trắng thừa, không phân biệt hoa thường. */
export function normalizeHeader(v: unknown): string {
  return String(v ?? "")
    .normalize("NFC")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

const FIELD_BY_NORMALIZED = new Map<string, SheetFieldKey>();
for (const f of SHEET_FIELDS) {
  for (const name of [f.header, ...(f.aliases ?? [])]) {
    FIELD_BY_NORMALIZED.set(normalizeHeader(name), f.key);
  }
}

export function isBlankRow(row: readonly unknown[] | undefined): boolean {
  return !row || row.every((v) => String(v ?? "").trim() === "");
}

/** Dòng tiêu đề hợp lệ = có ô "Sub ID" (để nhận ra dù cột bị dời chỗ). */
export function isHeaderRow(row: readonly unknown[] | undefined): boolean {
  return !!row && row.some((v) => FIELD_BY_NORMALIZED.get(normalizeHeader(v)) === "subId");
}

export type ColumnMap = Partial<Record<SheetFieldKey, number>>;

/**
 * Map trường → index cột (0-based) theo tiêu đề. Nếu 1 tiêu đề xuất hiện nhiều
 * lần thì lấy cột ĐẦU TIÊN (cột trùng phía sau thường là rác do copy/fill).
 */
export function buildColumnMap(headerRow: readonly unknown[]): ColumnMap {
  const map: ColumnMap = {};
  headerRow.forEach((cell, idx) => {
    const key = FIELD_BY_NORMALIZED.get(normalizeHeader(cell));
    if (key && map[key] === undefined) map[key] = idx;
  });
  return map;
}

/**
 * Tiêu đề các trường app cần mà dòng tiêu đề đang THIẾU. App không tự thêm
 * tiêu đề vào sheet dùng chung (BVP worker cũng thêm nhãn vào "ô trống kế
 * tiếp" — hai bên sẽ ghi đè nhãn của nhau), nên thiếu = dừng và báo.
 */
export function missingHeaders(
  headerRow: readonly unknown[],
  keys: readonly SheetFieldKey[],
): string[] {
  const map = buildColumnMap(headerRow);
  return SHEET_FIELDS.filter((f) => keys.includes(f.key) && map[f.key] === undefined).map(
    (f) => f.header,
  );
}

/** Nhãn cột thuộc BVP worker (tìm cột theo tên). App không bao giờ ghi các cột này. */
export const BVP_LABELS = ["BVP_ROW_ID", "Trạng thái Video", "Link driver video"];

/** Index cột có tiêu đề khớp `label` (đã chuẩn hoá), -1 nếu không có. */
export function findLabel(headerRow: readonly unknown[], label: string): number {
  const want = normalizeHeader(label);
  return headerRow.findIndex((v) => normalizeHeader(v) === want);
}

/**
 * Nhãn của app / BVP xuất hiện từ 2 lần trở lên ở dòng tiêu đề → không biết
 * cột nào đúng (BVP đọc ô đầu, ghi ô cuối), nên phải dừng thay vì đoán.
 */
export function duplicateLabels(headerRow: readonly unknown[]): string[] {
  const known = new Set<string>([...FIELD_BY_NORMALIZED.keys(), ...BVP_LABELS.map(normalizeHeader)]);
  const seen = new Map<string, { label: string; n: number }>();
  for (const v of headerRow) {
    const k = normalizeHeader(v);
    if (!k || !known.has(k)) continue;
    const key = FIELD_BY_NORMALIZED.get(k) ?? k;
    const e = seen.get(key) ?? { label: String(v).trim(), n: 0 };
    e.n++;
    seen.set(key, e);
  }
  return [...seen.values()].filter((e) => e.n > 1).map((e) => e.label);
}

/** Trường app tự ghi khi thêm dòng (M "Trạng thái", N "Điểm bán hàng" do người dùng tự điền). */
export const APPEND_FIELD_KEYS: SheetFieldKey[] = [
  "subId",
  "productName",
  "date",
  "employee",
  "shopeeUrl",
  "price",
  "commissionPercent",
  "estimatedCommission",
  "category",
  "source",
  "videoUrl",
  "fileUrl",
];

/**
 * Trường app ghi khi thêm dòng NẾU sheet có cột đó; thiếu cột thì vẫn ghi các
 * cột khác (không chặn cả dòng chỉ vì thiếu cột phụ).
 */
export const OPTIONAL_APPEND_FIELD_KEYS: SheetFieldKey[] = ["staffNote"];

/** Ô Google Sheets chứa tối đa 50.000 ký tự; ghi chú dài hơn mức này thì cắt. */
export const MAX_SHEET_NOTE_CHARS = 5000;

/**
 * Ghi chú nhân viên → giá trị ô gửi kiểu USER_ENTERED. Trống → null.
 * - Bỏ khoảng trắng đầu/cuối; cắt theo KÝ TỰ (Array.from) để không cắt đôi emoji.
 * - Luôn thêm dấu ' ở đầu: Sheets giữ nguyên văn bản (không đổi "0912345678"
 *   thành số mất số 0, "1/2" thành ngày, "50%" thành 0,5, không ăn dấu ' người
 *   gõ). Dấu ' này không hiển thị trên ô, và cũng chặn luôn = + - @ (công thức).
 */
export function sheetNote(note: string | null | undefined): string | null {
  const s = String(note ?? "").trim();
  if (!s) return null;
  const chars = Array.from(s);
  const text =
    chars.length > MAX_SHEET_NOTE_CHARS ? `${chars.slice(0, MAX_SHEET_NOTE_CHARS).join("")}…` : s;
  return `'${text}`;
}

/** Trường app ghi khi có điểm AI. */
export const SCORE_FIELD_KEYS: SheetFieldKey[] = ["policy", "copyright", "finalScore", "verdict"];

export type CellValue = string | number | null;

/**
 * Dựng 1 dòng theo ColumnMap: giá trị đặt đúng cột tiêu đề, ô khác để null
 * (null = không đụng tới). Trả độ dài = cột lớn nhất được ghi + 1.
 */
export function buildRow(
  values: Partial<Record<SheetFieldKey, CellValue>>,
  map: ColumnMap,
): CellValue[] {
  const cols = Object.entries(values)
    .filter(([k]) => map[k as SheetFieldKey] !== undefined)
    .map(([k, v]) => [map[k as SheetFieldKey] as number, v] as const);
  const width = cols.reduce((m, [c]) => Math.max(m, c + 1), 0);
  const row: CellValue[] = Array.from({ length: width }, () => null);
  for (const [c, v] of cols) row[c] = v;
  return row;
}

/**
 * Giá trị gửi với valueInputOption USER_ENTERED: số giữ là số; chuỗi bắt đầu
 * bằng = + - @ thêm dấu ' (Sheets coi là chữ, không hiển thị dấu ') để không
 * bị hiểu thành công thức; null → "" (giữ đúng vị trí cột trong mảng).
 */
export function toUserEnteredValue(v: CellValue): string | number {
  if (v === null) return "";
  if (typeof v === "number") return Number.isFinite(v) ? v : "";
  return /^[=+\-@]/.test(v) ? `'${v}` : v;
}

/** 0 → A, 25 → Z, 26 → AA … */
export function columnLetter(index: number): string {
  let n = index + 1;
  let s = "";
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

export type TabProps = {
  sheetId?: number | null;
  title?: string | null;
  index?: number | null;
  hidden?: boolean | null;
};

/**
 * Chọn tab ghi dữ liệu. `wanted` = gid (số sau #gid= trên URL, bền khi đổi tên
 * tab) hoặc tên tab. Không cấu hình → tab hiển thị đầu tiên. Không bao giờ
 * "đoán" sang tab khác khi tab chỉ định không tồn tại.
 */
export function pickTab<T extends TabProps>(tabs: readonly T[], wanted: string | null | undefined): T | null {
  const w = (wanted ?? "").trim();
  if (w) {
    if (/^\d+$/.test(w)) return tabs.find((t) => t.sheetId === Number(w)) ?? null;
    return tabs.find((t) => (t.title ?? "") === w) ?? null;
  }
  const visible = tabs.filter((t) => !t.hidden).sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  return visible[0] ?? null;
}

/** Trích tên tab an toàn cho A1 notation: 'Tên tab'!A1 (nhân đôi dấu nháy đơn). */
export function quoteSheetTitle(title: string): string {
  return `'${title.replace(/'/g, "''")}'`;
}

/** "dd/mm/yyyy" → số serial ngày của Google Sheets (gốc 30/12/1899). */
export function ddmmyyyyToSerial(s: string): number | null {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(s.trim());
  if (!m) return null;
  const utc = Date.UTC(Number(m[3]), Number(m[2]) - 1, Number(m[1]));
  if (Number.isNaN(utc)) return null;
  return Math.round(utc / 86_400_000) + 25_569;
}
