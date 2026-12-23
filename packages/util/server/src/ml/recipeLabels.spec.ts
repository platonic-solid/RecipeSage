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

import {
  buildRecipeLabelPrompt,
  heuristicRecipeLabels,
  normalizeRecipeLabelTitle,
  parseRecipeLabelResponse,
  reconcileSuggestedLabels,
  suggestRecipeLabels,
} from "./recipeLabels";

describe("normalizeRecipeLabelTitle", () => {
  it("normalizes common model output into a RecipeSage label title", () => {
    expect(normalizeRecipeLabelTitle(" #Cookies ")).toBe("cookies");
    expect(normalizeRecipeLabelTitle("Christmas!")).toBe("christmas");
    expect(normalizeRecipeLabelTitle("Gluten-Free")).toBe("gluten-free");
    expect(normalizeRecipeLabelTitle("1. cakes")).toBe("cakes");
  });

  it("rejects junk and overly long labels", () => {
    expect(normalizeRecipeLabelTitle("")).toBeNull();
    expect(normalizeRecipeLabelTitle("tags")).toBeNull();
    expect(normalizeRecipeLabelTitle("https://example.com")).toBeNull();
    expect(normalizeRecipeLabelTitle("cookies, cake")).toBeNull();
    expect(
      normalizeRecipeLabelTitle(
        "a label with far too many separate words to be useful",
      ),
    ).toBeNull();
    expect(normalizeRecipeLabelTitle("a".repeat(41))).toBeNull();
  });
});

describe("parseRecipeLabelResponse", () => {
  it("parses a structured labels array, dedupes, and drops junk", () => {
    expect(
      parseRecipeLabelResponse({
        labels: [
          "#Cookies",
          "Christmas",
          "cake!",
          "cookies",
          "https://example.com",
        ],
      }),
    ).toEqual(["cookies", "christmas", "cake"]);
  });

  it("tolerates code fences, trailing commas, and plain string lists", () => {
    expect(
      parseRecipeLabelResponse('```json\n{"labels":["cookies","cake",]}\n```'),
    ).toEqual(["cookies", "cake"]);
    expect(parseRecipeLabelResponse("cookies, cake\nchristmas")).toEqual([
      "cookies",
      "cake",
      "christmas",
    ]);
    expect(parseRecipeLabelResponse(["cookies", { title: "Cake" }])).toEqual([
      "cookies",
      "cake",
    ]);
  });

  it("returns no labels for non-label junk", () => {
    expect(
      parseRecipeLabelResponse({
        labels: [null, 3, "none", "   ", "#", "a".repeat(60)],
      }),
    ).toEqual([]);
    expect(parseRecipeLabelResponse(undefined)).toEqual([]);
  });
});

describe("heuristicRecipeLabels", () => {
  it("suggests christmas and cake for Christmas Pound Cake", () => {
    expect(heuristicRecipeLabels({ title: "Christmas Pound Cake" })).toEqual([
      "christmas",
      "cake",
    ]);
  });

  it("uses ingredients and instructions as well as the title", () => {
    expect(
      heuristicRecipeLabels({
        title: "Grandma's Chocolate Chip Cookies",
      }),
    ).toEqual(expect.arrayContaining(["cookies", "chocolate"]));

    expect(
      heuristicRecipeLabels({
        title: "Sunday dinner",
        ingredients: "1 whole chicken\n2 tbsp butter",
        instructions: "Roast until golden.",
      }),
    ).toContain("chicken");
  });

  it("returns no labels for an empty context", () => {
    expect(heuristicRecipeLabels({})).toEqual([]);
  });
});

describe("reconcileSuggestedLabels", () => {
  const existingLabels = [
    { id: "label-1", title: "Christmas" },
    { id: "label-2", title: "CAKE" },
    { id: "label-3", title: "dinner" },
  ];

  it("reuses existing labels case-insensitively", () => {
    expect(
      reconcileSuggestedLabels(
        ["christmas", "cake", "cookies"],
        existingLabels,
      ),
    ).toEqual([
      { title: "christmas", existingLabelId: "label-1" },
      { title: "cake", existingLabelId: "label-2" },
      { title: "cookies", existingLabelId: null },
    ]);
  });

  it("dedupes suggestions and ignores invalid titles", () => {
    expect(
      reconcileSuggestedLabels(
        ["cookies", "COOKIES", "  ", "x".repeat(50)],
        [],
      ),
    ).toEqual([{ title: "cookies", existingLabelId: null }]);
  });
});

describe("buildRecipeLabelPrompt", () => {
  it("includes recipe context and existing labels but caps long text", () => {
    const { system, prompt } = buildRecipeLabelPrompt(
      {
        title: "Christmas Pound Cake",
        description: "A festive cake",
        ingredients: "flour\nbutter",
        instructions: `${"step ".repeat(2000)}UNIQUE_TAIL`,
      },
      ["christmas", "cake"],
    );

    expect(system).toContain("lowercase");
    expect(prompt).toContain("Title:\nChristmas Pound Cake");
    expect(prompt).toContain("Ingredients:\nflour butter");
    expect(prompt).toContain(
      "Existing labels (reuse when they fit):\nchristmas, cake",
    );
    expect(prompt).not.toContain("UNIQUE_TAIL");
    expect(prompt.length).toBeLessThan(3000);
  });
});

describe("suggestRecipeLabels", () => {
  beforeEach(() => {
    generateTextMock.mockReset();
  });

  it("merges validated model labels with deterministic title labels", async () => {
    generateTextMock.mockResolvedValue({
      output: {
        labels: ["dessert", "Christmas", "https://example.com"],
      },
      totalUsage: { totalTokens: 42 },
    });

    const result = await suggestRecipeLabels(
      { title: "Christmas Pound Cake" },
      ["dessert"],
    );

    expect(result).toEqual(["dessert", "christmas", "cake"]);
    expect(generateTextMock).toHaveBeenCalledTimes(1);
    const call = generateTextMock.mock.calls[0][0] as {
      prompt: string;
      system: string;
    };
    expect(call.prompt).toContain("Christmas Pound Cake");
    expect(call.prompt).toContain(
      "Existing labels (reuse when they fit):\ndessert",
    );
  });

  it("falls back to keyword labels when the model rejects", async () => {
    generateTextMock.mockRejectedValue(new Error("gateway offline"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    const result = await suggestRecipeLabels({
      title: "Christmas Pound Cake",
    });

    expect(result).toEqual(["christmas", "cake"]);
    warn.mockRestore();
  });

  it("falls back when the model returns unusable labels", async () => {
    generateTextMock.mockResolvedValue({
      output: {
        labels: ["", "###", "https://example.com", "a".repeat(80)],
      },
      totalUsage: { totalTokens: 5 },
    });

    const result = await suggestRecipeLabels({
      title: "Christmas Pound Cake",
    });

    expect(result).toEqual(["christmas", "cake"]);
  });

  it("does not call the model without recipe context", async () => {
    const result = await suggestRecipeLabels({});

    expect(result).toEqual([]);
    expect(generateTextMock).not.toHaveBeenCalled();
  });
});
