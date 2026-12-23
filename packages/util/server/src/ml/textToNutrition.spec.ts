import { beforeEach, describe, expect, it, vi } from "vitest";

const { generateTextMock } = vi.hoisted(() => ({
  generateTextMock: vi.fn(),
}));

vi.mock("ai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("ai")>();
  return {
    ...actual,
    generateText: (...args: unknown[]) => generateTextMock(...args),
  };
});

import { textToNutrition } from "./textToNutrition";

describe("textToNutrition", () => {
  beforeEach(() => {
    generateTextMock.mockReset();
  });

  it("converts numeric strings and keeps missing fields null", async () => {
    generateTextMock.mockResolvedValue({
      output: {
        servingSize: "1 cookie",
        calories: "162",
        totalFat: "10",
        saturatedFat: "4",
        transFat: "",
        polyunsaturatedFat: "",
        monounsaturatedFat: "",
        cholesterol: "28",
        sodium: "30",
        totalCarbs: "17",
        dietaryFiber: "1",
        totalSugars: "",
        addedSugars: "",
        protein: "2",
        vitaminD: "",
        calcium: "",
        iron: "",
        potassium: "56",
        otherDetails:
          "2% calcium, 4% iron, 6% vitamin A, 2% vitamin C, 10% folate",
      },
      totalUsage: { totalTokens: 10 },
    });

    const result = await textToNutrition(
      "PER COOKIE: about 162 cal, 2 g pro, 10 g total fat (4 g sat. fat), 17 g carb, 1 g fibre, 28 mg chol, 30 mg sodium, 56 mg potassium. % RDI: 2% calcium, 4% iron, 6% vit A, 2% vit C, 10% folate.",
    );

    expect(result).toEqual(
      expect.objectContaining({
        servingSize: "1 cookie",
        calories: 162,
        totalFat: 10,
        saturatedFat: 4,
        cholesterol: 28,
        sodium: 30,
        totalCarbs: 17,
        dietaryFiber: 1,
        protein: 2,
        potassium: 56,
        otherDetails:
          "2% calcium, 4% iron, 6% vitamin A, 2% vitamin C, 10% folate",
      }),
    );
    expect(result?.transFat).toBeNull();
    expect(result?.calcium).toBeNull();
    expect(result?.iron).toBeNull();
  });

  it("does not turn invalid numeric text into a number", async () => {
    generateTextMock.mockResolvedValue({
      output: {
        servingSize: "null",
        calories: "about 162",
        totalFat: "10 g",
        saturatedFat: "",
        transFat: "0",
        polyunsaturatedFat: "null",
        monounsaturatedFat: "",
        cholesterol: "",
        sodium: "",
        totalCarbs: "",
        dietaryFiber: "",
        totalSugars: "",
        addedSugars: "",
        protein: "",
        vitaminD: "",
        calcium: "2%",
        iron: "",
        potassium: "",
        otherDetails: "",
      },
      totalUsage: { totalTokens: 10 },
    });

    const result = await textToNutrition(
      "The nutrition label is damaged and none of its numbers are legible.",
    );

    expect(result?.servingSize).toBeNull();
    expect(result?.calories).toBeNull();
    expect(result?.totalFat).toBeNull();
    expect(result?.calcium).toBeNull();
    expect(result?.transFat).toBe(0);
    expect(result?.otherDetails).toBeNull();
  });

  it("uses an explicitly labelled amount when the model copies the wrong number", async () => {
    generateTextMock.mockResolvedValue({
      output: {
        servingSize: "1 cookie",
        calories: "162",
        totalFat: "10",
        saturatedFat: "4",
        transFat: "",
        polyunsaturatedFat: "",
        monounsaturatedFat: "",
        cholesterol: "28",
        sodium: "30",
        totalCarbs: "17",
        dietaryFiber: "1",
        totalSugars: "",
        addedSugars: "",
        protein: "2",
        vitaminD: "",
        calcium: "",
        iron: "",
        // Apple FM has been observed to copy the sodium value here.
        potassium: "30",
        otherDetails: "% RDI: 2% calcium",
      },
      totalUsage: { totalTokens: 10 },
    });

    const result = await textToNutrition(
      "PER COOKIE: about 162 cal, 2 g pro, 10 g total fat (4 g sat. fat), 17 g carb, 1 g fibre, 28 mg chol, 30 mg sodium, 56 mg potassium. % RDI: 2% calcium.",
    );

    expect(result?.sodium).toBe(30);
    expect(result?.potassium).toBe(56);
  });
});
