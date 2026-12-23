import { z } from "zod";
import { metrics } from "../general";
import { generateText, Output } from "ai";
import { aiProvider } from "./vercel";
import { AI_REQUEST_TIMEOUT_MS } from "./AI_REQUEST_TIMEOUT_MS";
import { config } from "../general/config";
import { withLLMRetryOptional } from "./withLLMRetryOptional";
import { aiStructuredModel } from "./aiStructuredModel";

export const nutritionSchema = z.object({
  servingSize: z
    .string()
    .nullable()
    .describe("Serving size description, e.g. '1 cup (240g)'"),
  calories: z.number().nullable().describe("Calories per serving in kcal"),
  totalFat: z.number().nullable().describe("Total fat per serving in grams"),
  saturatedFat: z
    .number()
    .nullable()
    .describe("Saturated fat per serving in grams"),
  transFat: z.number().nullable().describe("Trans fat per serving in grams"),
  polyunsaturatedFat: z
    .number()
    .nullable()
    .describe("Polyunsaturated fat per serving in grams"),
  monounsaturatedFat: z
    .number()
    .nullable()
    .describe("Monounsaturated fat per serving in grams"),
  cholesterol: z
    .number()
    .nullable()
    .describe("Cholesterol per serving in milligrams"),
  sodium: z.number().nullable().describe("Sodium per serving in milligrams"),
  totalCarbs: z
    .number()
    .nullable()
    .describe("Total carbohydrates per serving in grams"),
  dietaryFiber: z
    .number()
    .nullable()
    .describe("Dietary fiber per serving in grams"),
  totalSugars: z
    .number()
    .nullable()
    .describe("Total sugars per serving in grams"),
  addedSugars: z
    .number()
    .nullable()
    .describe("Added sugars per serving in grams"),
  protein: z.number().nullable().describe("Protein per serving in grams"),
  vitaminD: z
    .number()
    .nullable()
    .describe("Vitamin D per serving in micrograms"),
  calcium: z.number().nullable().describe("Calcium per serving in milligrams"),
  iron: z.number().nullable().describe("Iron per serving in milligrams"),
  potassium: z
    .number()
    .nullable()
    .describe("Potassium per serving in milligrams"),
  otherDetails: z
    .string()
    .nullable()
    .describe(
      "Any nutrition details that do not fit the numeric fields, such as percent daily values or vitamins without a dedicated field. Preserve as printed.",
    ),
});

export type NutritionOutput = z.infer<typeof nutritionSchema>;

// Foundation Models fills missing numeric properties with 0. Ask for strings
// instead (its natural missing value is an empty string) and convert only
// values that are unambiguously numbers. This keeps absent nutrients null
// instead of recording false zeros.
const nutritionExtractionSchema = z.object({
  servingSize: z
    .string()
    .nullable()
    .describe("Serving size description, e.g. '1 cookie' or '1 cup (240g)'"),
  calories: z
    .string()
    .nullable()
    .describe("Calories per serving in kcal, digits only; empty if absent"),
  totalFat: z
    .string()
    .nullable()
    .describe("Total fat per serving in grams, digits only; empty if absent"),
  saturatedFat: z
    .string()
    .nullable()
    .describe(
      "Saturated fat per serving in grams, digits only; empty if absent",
    ),
  transFat: z
    .string()
    .nullable()
    .describe("Trans fat per serving in grams, digits only; empty if absent"),
  polyunsaturatedFat: z
    .string()
    .nullable()
    .describe(
      "Polyunsaturated fat per serving in grams, digits only; empty if absent",
    ),
  monounsaturatedFat: z
    .string()
    .nullable()
    .describe(
      "Monounsaturated fat per serving in grams, digits only; empty if absent",
    ),
  cholesterol: z
    .string()
    .nullable()
    .describe(
      "Cholesterol per serving in milligrams, digits only; empty if absent",
    ),
  sodium: z
    .string()
    .nullable()
    .describe("Sodium per serving in milligrams, digits only; empty if absent"),
  totalCarbs: z
    .string()
    .nullable()
    .describe(
      "Total carbohydrates per serving in grams, digits only; empty if absent",
    ),
  dietaryFiber: z
    .string()
    .nullable()
    .describe(
      "Dietary fiber per serving in grams, digits only; empty if absent",
    ),
  totalSugars: z
    .string()
    .nullable()
    .describe(
      "Total sugars per serving in grams, digits only; empty if absent",
    ),
  addedSugars: z
    .string()
    .nullable()
    .describe(
      "Added sugars per serving in grams, digits only; empty if absent",
    ),
  protein: z
    .string()
    .nullable()
    .describe("Protein per serving in grams, digits only; empty if absent"),
  vitaminD: z
    .string()
    .nullable()
    .describe(
      "Vitamin D per serving in micrograms, digits only; empty if absent",
    ),
  calcium: z
    .string()
    .nullable()
    .describe(
      "Calcium per serving in milligrams, digits only; empty if absent. Do not put a percent daily value here.",
    ),
  iron: z
    .string()
    .nullable()
    .describe(
      "Iron per serving in milligrams, digits only; empty if absent. Do not put a percent daily value here.",
    ),
  potassium: z
    .string()
    .nullable()
    .describe(
      "Potassium per serving in milligrams, digits only; empty if absent",
    ),
  otherDetails: z
    .string()
    .nullable()
    .describe(
      "Any nutrition details that do not fit the numeric fields, including percent daily values, e.g. '2% calcium, 4% iron'. Preserve as printed.",
    ),
});

const nutritionModelSchema = aiStructuredModel(nutritionExtractionSchema);

const textOrNull = (value: string | null | undefined): string | null => {
  const text = (value ?? "").trim();
  if (!text || /^(null|none|n\/a)$/i.test(text)) return null;
  return text;
};

const numberOrNull = (value: string | null | undefined): number | null => {
  const text = textOrNull(value);
  if (!text) return null;
  const normalized = text.replace(/,/g, "");
  if (!/^\d+(?:\.\d+)?$/.test(normalized)) return null;
  return Number(normalized);
};

const toNutritionOutput = (
  raw: z.infer<typeof nutritionExtractionSchema>,
): NutritionOutput => ({
  servingSize: textOrNull(raw.servingSize),
  calories: numberOrNull(raw.calories),
  totalFat: numberOrNull(raw.totalFat),
  saturatedFat: numberOrNull(raw.saturatedFat),
  transFat: numberOrNull(raw.transFat),
  polyunsaturatedFat: numberOrNull(raw.polyunsaturatedFat),
  monounsaturatedFat: numberOrNull(raw.monounsaturatedFat),
  cholesterol: numberOrNull(raw.cholesterol),
  sodium: numberOrNull(raw.sodium),
  totalCarbs: numberOrNull(raw.totalCarbs),
  dietaryFiber: numberOrNull(raw.dietaryFiber),
  totalSugars: numberOrNull(raw.totalSugars),
  addedSugars: numberOrNull(raw.addedSugars),
  protein: numberOrNull(raw.protein),
  vitaminD: numberOrNull(raw.vitaminD),
  calcium: numberOrNull(raw.calcium),
  iron: numberOrNull(raw.iron),
  potassium: numberOrNull(raw.potassium),
  otherDetails: textOrNull(raw.otherDetails),
});

type NumericNutritionField = Exclude<
  keyof NutritionOutput,
  "servingSize" | "otherDetails"
>;

// Apple FM occasionally copies one nutrient's number into the next. These
// patterns recover numbers that are explicitly attached to a label in common
// nutrition lines (e.g. "30 mg sodium, 56 mg potassium"). Leave the model's
// answer alone when there is no unambiguous printed value.
const printedNutrientPatterns: ReadonlyArray<
  readonly [NumericNutritionField, readonly RegExp[]]
> = [
  ["calories", [/\b(\d+(?:\.\d+)?)\s*(?:kcal|cal(?:orie)?s?)\b/i]],
  ["protein", [/\b(\d+(?:\.\d+)?)\s*g\s+(?:pro|protein)\b/i]],
  ["totalFat", [/\b(\d+(?:\.\d+)?)\s*g\s+total\s*fat\b/i]],
  ["saturatedFat", [/\b(\d+(?:\.\d+)?)\s*g\s+sat(?:urated)?\.?\s*fat\b/i]],
  [
    "totalCarbs",
    [/\b(\d+(?:\.\d+)?)\s*g\s+(?:total\s+)?carb(?:ohydrates?|s)?\b/i],
  ],
  ["dietaryFiber", [/\b(\d+(?:\.\d+)?)\s*g\s+(?:dietary\s+)?fib(?:re|er)\b/i]],
  ["cholesterol", [/\b(\d+(?:\.\d+)?)\s*mg\s+(?:chol|cholesterol)\b/i]],
  ["sodium", [/\b(\d+(?:\.\d+)?)\s*mg\s+sodium\b/i]],
  ["potassium", [/\b(\d+(?:\.\d+)?)\s*mg\s+potassium\b/i]],
];

const applyPrintedNutrients = (
  output: NutritionOutput,
  text: string,
): NutritionOutput => {
  for (const [field, patterns] of printedNutrientPatterns) {
    const matches = new Set<number>();
    for (const pattern of patterns) {
      const match = pattern.exec(text);
      if (match) matches.add(Number(match[1]));
    }
    if (matches.size === 1) {
      output[field] = [...matches][0];
    }
  }
  return output;
};

export const textToNutrition = async (
  text: string,
): Promise<NutritionOutput | undefined> => {
  metrics.convertTextToRecipe.inc();

  if (text.length < 10) return;
  if (text.length > 20000) text = text.substring(0, 20000);

  const llmResponse = await withLLMRetryOptional(
    "text_to_nutrition",
    config.ai.model.nutrition,
    async (temperature, onStepEnd) => {
      const response = await generateText({
        system:
          "You are a nutrition data extraction utility. Extract nutrition information from the provided text. Only extract values that are explicitly stated in the text. If a value is not present, return an empty string for that field. Do not estimate or calculate values that are not provided. All values should be per serving.",
        model: aiProvider(config.ai.model.nutrition, {
          requireParameters: true,
          disableReasoning: true,
        }),
        temperature,
        timeout: AI_REQUEST_TIMEOUT_MS,
        prompt:
          "Extract the nutrition information from this text. Only include values that are explicitly mentioned. Use an empty string for any value not found in the text; do not use zero unless the text says zero. Write numeric fields as digits without units. Do not turn a percent daily value into milligrams; put percent daily values in otherDetails. If a serving is described, set servingSize.\n\n" +
          text,
        output: Output.object({
          schema: nutritionModelSchema,
        }),
        onStepEnd,
      });

      if (response.totalUsage.totalTokens !== undefined) {
        metrics.llmTokensConsumed.observe(
          {
            category: "textToNutrition",
          },
          response.totalUsage.totalTokens,
        );
      }

      return response.output;
    },
  );

  return llmResponse
    ? applyPrintedNutrients(toNutritionOutput(llmResponse), text)
    : undefined;
};
