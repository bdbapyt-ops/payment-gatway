import { describe, expect, it } from "vitest";
import { getStatus, poishaToBdt, safeSuccessUrl } from "./utils";

describe("getStatus", () => {
  it("normalizes status strings and response objects", () => {
    expect(getStatus("pending_review")).toBe("PENDING_REVIEW");
    expect(getStatus({ status: "SMS_MATCHED" })).toBe("SMS_MATCHED");
  });

  describe("poishaToBdt", () => {
    it("converts integer poisha to a two-decimal BDT amount", () => {
      expect(poishaToBdt(15025)).toBe("150.25");
    });

    it("does not display missing or invalid values as an amount", () => {
      expect(poishaToBdt(null)).toBe("—");
      expect(poishaToBdt("not-an-amount")).toBe("—");
    });
  });

  describe("safeSuccessUrl", () => {
    it("accepts backend-provided HTTP(S) destinations", () => {
      expect(safeSuccessUrl("/receipt", "https://shop.example")).toBe("https://shop.example/receipt");
      expect(safeSuccessUrl("https://receipt.example/done", "https://shop.example")).toBe("https://receipt.example/done");
    });

    it("rejects script URLs and non-string values", () => {
      expect(safeSuccessUrl("javascript:alert(1)", "https://shop.example")).toBeNull();
      expect(safeSuccessUrl(null, "https://shop.example")).toBeNull();
    });
  });

  it("returns an empty string when the response has no status", () => {
    expect(getStatus(null)).toBe("");
    expect(getStatus({ state: "FAILED" })).toBe("");
  });
});
