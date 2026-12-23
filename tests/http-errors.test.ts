import { describe, expect, it } from "vitest";
import { handleApiError } from "@/lib/http";

describe("handleApiError — lỗi do dữ liệu nhập không thành 'Lỗi hệ thống'", () => {
  it("22003 numeric overflow (vd % hoa hồng >= 10.000) -> 400 có hướng dẫn", async () => {
    const res = handleApiError({
      code: "22003",
      message: "numeric field overflow",
      details:
        "A field with precision 6, scale 2 must round to an absolute value less than 10^4.",
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/hoa hồng/);
    expect(body.error).not.toMatch(/Lỗi hệ thống/);
  });

  it("lỗi lạ vẫn là 500", async () => {
    const res = handleApiError({ code: "XX000", message: "boom" });
    expect(res.status).toBe(500);
  });
});
