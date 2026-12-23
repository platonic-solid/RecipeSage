import { describe, expect, it } from "vitest";
import { repairCreateRecipeArguments } from "./assistant";

describe("repairCreateRecipeArguments", () => {
  it("parses a JSON-encoded instructions array with a trailing comma", () => {
    const input = {
      title: "Scrambled eggs",
      ingredients: ["2 eggs"],
      instructions: '["Crack the eggs.", "Cook them."],',
    };

    const repaired = repairCreateRecipeArguments(JSON.stringify(input));

    expect(JSON.parse(repaired as string).instructions).toEqual([
      "Crack the eggs.",
      "Cook them.",
    ]);
  });

  it("splits newline-separated ingredients and instructions into arrays", () => {
    const input = {
      title: "Scrambled eggs",
      ingredients: "2 eggs\n1 tsp butter",
      instructions: "Crack the eggs.\nCook them.",
    };

    const repaired = repairCreateRecipeArguments(JSON.stringify(input));

    expect(JSON.parse(repaired as string)).toMatchObject({
      ingredients: ["2 eggs", "1 tsp butter"],
      instructions: ["Crack the eggs.", "Cook them."],
    });
  });

  it("leaves already-valid arguments alone", () => {
    const input = {
      title: "Scrambled eggs",
      ingredients: ["2 eggs"],
      instructions: ["Crack the eggs."],
    };

    expect(repairCreateRecipeArguments(JSON.stringify(input))).toBeNull();
  });
});
