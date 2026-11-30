import { describe, expect, it } from "vitest";
import { findRedactions, type OcrWord } from "@/modules/finance/ui/redact-card";
import { cardRedactNames } from "@/modules/finance/accounts/images";

const w = (text: string, x0: number, line: number): OcrWord => ({ text, bbox: { x0, y0: line * 20, x1: x0 + text.length * 10, y1: line * 20 + 15 }, line });
const names = { surnames: ["Example"], givenNames: ["Pat", "Sam"] };

describe("card photo redaction", () => {
  it("covers card digits except the last 4, codes and member numbers", () => {
    const words = [w("4465", 0, 0), w("1234", 50, 0), w("9876", 100, 0), w("4517", 150, 0), w("0410", 0, 1), w("9062490884", 0, 2)];
    const boxes = findRedactions(words, "4517", names);
    expect(boxes).toHaveLength(5);
    expect(boxes.some((b) => b.x0 === 150 && b.y0 === 0)).toBe(false);
  });

  it("keeps only the last 4 of a longer run (Amex prints 5 together)", () => {
    const [box] = findRedactions([w("42009", 100, 0)], "2009", names);
    expect(box.x0).toBe(100);
    expect(box.x1).toBeCloseTo(110);
  });

  it("covers every digit run when the last 4 is unknown", () => {
    expect(findRedactions([w("4517", 0, 0), w("12", 50, 0)], null, names)).toHaveLength(1);
  });

  it("covers surnames, and the word after a first name, but keeps first names", () => {
    const words = [w("PAT", 0, 0), w("A", 40, 0), w("OTHERNAME", 60, 0), w("SAM", 0, 1), w("EXAMPLE", 40, 1), w("VISA", 0, 2)];
    const boxes = findRedactions(words, null, names);
    expect(boxes.map((b) => b.x0 + "," + b.y0).sort()).toEqual(["40,20", "60,0"]);
  });

  it("takes surnames and first names from the legal-names setting", () => {
    expect(cardRedactNames(["Pat Q Example=Patty", "Sam Other"])).toEqual({ surnames: ["Example", "Other"], givenNames: ["Pat", "Patty", "Sam"] });
  });
});
