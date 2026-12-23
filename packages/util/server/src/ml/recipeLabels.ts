import { generateText, Output } from "ai";
import { z } from "zod";
import { cleanLabelTitle } from "@recipesage/util/shared";
import { config } from "../general/config";
import { metrics } from "../general";
import { AI_REQUEST_TIMEOUT_MS } from "./AI_REQUEST_TIMEOUT_MS";
import { aiProvider } from "./vercel";
import { aiStructuredModel } from "./aiStructuredModel";
import { withLLMRetryOptional } from "./withLLMRetryOptional";

export const RECIPE_LABEL_SUGGESTION_MAX_LENGTH = 40;
export const RECIPE_LABEL_SUGGESTION_MAX_COUNT = 8;

const MAX_TITLE_CHARS = 160;
const MAX_DESCRIPTION_CHARS = 320;
const MAX_INGREDIENTS_CHARS = 900;
const MAX_INSTRUCTIONS_CHARS = 600;
const MAX_EXISTING_LABEL_TITLES_CHARS = 400;
const MAX_PARSED_LABELS = 12;
const RECIPE_LABEL_REQUEST_TIMEOUT_MS = Math.min(AI_REQUEST_TIMEOUT_MS, 15_000);

export const recipeLabelContextSchema = z.object({
  title: z.string().max(500).optional(),
  description: z.string().max(5000).optional(),
  ingredients: z.string().max(50000).optional(),
  instructions: z.string().max(50000).optional(),
});

export type RecipeLabelContext = z.infer<typeof recipeLabelContextSchema>;

export const recipeLabelSuggestionSchema = z.object({
  title: z.string(),
  existingLabelId: z.string().nullable(),
});

export type RecipeLabelSuggestion = z.infer<typeof recipeLabelSuggestionSchema>;

export const recipeLabelSuggestionsSchema = z.object({
  suggestions: z.array(recipeLabelSuggestionSchema),
});

export interface ExistingLabelLike {
  id: string;
  title: string;
}

const recipeLabelModelSchema = z.object({
  labels: z
    .array(z.string())
    .describe("Short lowercase recipe labels, best matches first"),
});

const recipeLabelModelOutputSchema = aiStructuredModel(recipeLabelModelSchema);

const JUNK_LABEL_TITLES = new Set([
  "n/a",
  "na",
  "none",
  "null",
  "unknown",
  "label",
  "labels",
  "tag",
  "tags",
  "recipe",
  "recipes",
  "untagged",
  "unlabeled",
  "un-labeled",
]);

// Labels must be short, single-line, human-readable words. Existing
// RecipeSage label titles are normalized by cleanLabelTitle (lowercase,
// comma-free), so suggestions are normalized the same way before matching.
const LABEL_TITLE_PATTERN = /^[\p{L}\p{N}][\p{L}\p{N}'’\- ]*$/u;

export const normalizeRecipeLabelTitle = (raw: string): string | null => {
  let title = raw
    .replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "")
    .replace(/^[\s"'`#]+|[\s"'`]+$/g, "")
    .replace(/[.!?:;]+$/g, "")
    .replace(/[’]/g, "'")
    .replace(/\s+/g, " ")
    .trim();

  if (!title) return null;
  if (/[,\n\r;]/.test(title)) return null;

  title = cleanLabelTitle(title);

  if (
    title.length < 2 ||
    title.length > RECIPE_LABEL_SUGGESTION_MAX_LENGTH ||
    !/\p{L}/u.test(title) ||
    title.split(" ").length > 4 ||
    !LABEL_TITLE_PATTERN.test(title) ||
    JUNK_LABEL_TITLES.has(title)
  ) {
    return null;
  }

  return title;
};

const stripCodeFence = (text: string): string =>
  text
    .replace(/^```[a-zA-Z0-9_-]*\s*/m, "")
    .replace(/\s*```$/m, "")
    .trim();

const parseJsonLike = (text: string): unknown | undefined => {
  const stripped = stripCodeFence(text);
  if (!stripped.startsWith("[") && !stripped.startsWith("{")) {
    return undefined;
  }
  try {
    return JSON.parse(stripped);
  } catch {
    try {
      // Local models occasionally emit trailing commas.
      return JSON.parse(stripped.replace(/,\s*([\]}])/g, "$1"));
    } catch {
      return undefined;
    }
  }
};

const flattenRecipeLabelResponse = (value: unknown, depth = 0): string[] => {
  if (value === null || value === undefined || depth > 4) return [];
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return [];
    const parsed = parseJsonLike(trimmed);
    if (parsed !== undefined) {
      return flattenRecipeLabelResponse(parsed, depth + 1);
    }
    return [trimmed];
  }
  if (Array.isArray(value)) {
    return value.flatMap((item) => flattenRecipeLabelResponse(item, depth + 1));
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    for (const key of ["labels", "tags", "suggestions"]) {
      if (key in record) {
        return flattenRecipeLabelResponse(record[key], depth + 1);
      }
    }
    for (const key of ["title", "label", "name", "text"]) {
      if (typeof record[key] === "string") {
        return [record[key]];
      }
    }
  }
  return [];
};

const splitLabelCandidates = (text: string): string[] =>
  text
    .split(/[,;\n\r]+/)
    .map((part) => part.trim())
    .filter(Boolean);

const expandHashtags = (candidate: string): string[] => {
  if (/^#[\p{L}\p{N}_-]+(?:\s+#[\p{L}\p{N}_-]+)*$/u.test(candidate)) {
    return candidate.split(/\s+/);
  }
  return [candidate];
};

export const parseRecipeLabelResponse = (value: unknown): string[] => {
  const titles: string[] = [];
  const seen = new Set<string>();

  for (const text of flattenRecipeLabelResponse(value)) {
    for (const candidate of splitLabelCandidates(text)) {
      for (const piece of expandHashtags(candidate)) {
        const normalized = normalizeRecipeLabelTitle(piece);
        if (!normalized || seen.has(normalized)) continue;
        seen.add(normalized);
        titles.push(normalized);
        if (titles.length >= MAX_PARSED_LABELS) return titles;
      }
    }
  }

  return titles;
};

interface RecipeLabelRule {
  tag: string;
  pattern: RegExp;
}

// Ordered by priority; matches in the title are placed before matches in
// body text. Kept deliberately small and specific so the fallback does not
// invent labels when the local model is unavailable.
const RECIPE_LABEL_RULES: RecipeLabelRule[] = [
  {
    tag: "christmas",
    pattern: /\b(christmas|xmas|yuletide)\b/i,
  },
  { tag: "thanksgiving", pattern: /\bthanksgiving\b/i },
  { tag: "halloween", pattern: /\bhalloween\b/i },
  { tag: "easter", pattern: /\beaster\b/i },
  {
    tag: "cookies",
    pattern:
      /\b(cookies?|cookie dough|shortbreads?|biscotti|snickerdoodles?|macaroons?|macarons?)\b/i,
  },
  {
    tag: "cake",
    pattern:
      /\b(cakes?|pound cakes?|bundt|chiffon cake|angel food cake|coffee cake)\b/i,
  },
  { tag: "cupcakes", pattern: /\bcupcakes?\b/i },
  {
    tag: "bread",
    pattern:
      /\b(breads?|sourdough|baguettes?|brioche|focaccia|dinner rolls?|quick breads?)\b/i,
  },
  { tag: "pie", pattern: /\b(pies?|galettes?|tarts?)\b/i },
  { tag: "muffins", pattern: /\bmuffins?\b/i },
  { tag: "brownies", pattern: /\bbrownies?\b/i },
  {
    tag: "bars",
    pattern:
      /\b(lemon bars?|blondies?|brownie bars?|cookie bars?|granola bars?|magic bars?|pecan bars?|pumpkin bars?)\b/i,
  },
  {
    tag: "soup",
    pattern: /\b(soups?|stews?|chilis?|chowders?|bisques?)\b/i,
  },
  { tag: "salad", pattern: /\bsalads?\b/i },
  {
    tag: "pasta",
    pattern:
      /\b(pasta|spaghetti|lasagn[ae]|penne|fettuccine|macaroni|mac and cheese|noodles?)\b/i,
  },
  { tag: "chicken", pattern: /\bchicken\b/i },
  { tag: "beef", pattern: /\b(beef|steaks?|brisket)\b/i },
  { tag: "pork", pattern: /\b(pork|bacon|ham|sausages?)\b/i },
  {
    tag: "seafood",
    pattern:
      /\b(seafood|fish|salmon|shrimps?|prawns?|tuna|cod|tilapia|crab|lobster)\b/i,
  },
  {
    tag: "breakfast",
    pattern:
      /\b(breakfast|brunch|pancakes?|waffles?|french toast|granola|oatmeal|porridge)\b/i,
  },
  { tag: "dessert", pattern: /\b(desserts?)\b/i },
  {
    tag: "snacks",
    pattern: /\b(snacks?|appetizers?|party mix|trail mix)\b/i,
  },
  { tag: "vegetarian", pattern: /\bvegetarian\b/i },
  { tag: "vegan", pattern: /\bvegan\b/i },
  { tag: "gluten-free", pattern: /\bgluten[- ]free\b/i },
  {
    tag: "slow cooker",
    pattern: /\b(slow[- ]cooker|crock ?pot)\b/i,
  },
  { tag: "chocolate", pattern: /\bchocolate\b/i },
  { tag: "sandwich", pattern: /\b(sandwich(?:es)?|burgers?|sliders?)\b/i },
];

const forKeywordMatching = (value: string | null | undefined): string =>
  (value ?? "")
    .slice(0, 20000)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

const matchingTags = (text: string): string[] =>
  RECIPE_LABEL_RULES.filter((rule) => rule.pattern.test(text)).map(
    (rule) => rule.tag,
  );

export const heuristicRecipeLabels = (
  context: RecipeLabelContext,
): string[] => {
  const title = forKeywordMatching(context.title);
  const body = forKeywordMatching(
    [context.description, context.ingredients, context.instructions].join("\n"),
  );

  const tags = [...matchingTags(title), ...matchingTags(body)];
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const tag of tags) {
    if (seen.has(tag)) continue;
    seen.add(tag);
    unique.push(tag);
    if (unique.length >= RECIPE_LABEL_SUGGESTION_MAX_COUNT) break;
  }
  return unique;
};

const compressForPrompt = (
  value: string | null | undefined,
  maxChars: number,
): string =>
  (value ?? "").replace(/\s+/g, " ").trim().slice(0, maxChars).trim();

export const buildRecipeLabelPrompt = (
  context: RecipeLabelContext,
  existingLabelTitles: string[] = [],
): { system: string; prompt: string } => {
  const system =
    "You tag recipes in a personal recipe collection. Suggest 2 to 6 short lowercase labels that describe the recipe. Only use information present in the recipe. Prefer an existing label when one fits. Good labels name the dish type, key ingredient, meal, dietary type, or occasion (for example cookies, christmas, cake). Each label is 1 or 2 words with no punctuation or hashtags. Return the best labels first.";

  const sections: string[] = [];
  const addSection = (label: string, value: string | undefined): void => {
    if (value) sections.push(`${label}:\n${value}`);
  };

  addSection("Title", compressForPrompt(context.title, MAX_TITLE_CHARS));
  addSection(
    "Description",
    compressForPrompt(context.description, MAX_DESCRIPTION_CHARS),
  );
  addSection(
    "Ingredients",
    compressForPrompt(context.ingredients, MAX_INGREDIENTS_CHARS),
  );
  addSection(
    "Instructions",
    compressForPrompt(context.instructions, MAX_INSTRUCTIONS_CHARS),
  );

  const existing = existingLabelTitles
    .map((title) => title.trim())
    .filter(Boolean)
    .join(", ")
    .slice(0, MAX_EXISTING_LABEL_TITLES_CHARS)
    .trim();
  if (existing) {
    sections.push(`Existing labels (reuse when they fit):\n${existing}`);
  }

  const prompt = `Suggest labels for this recipe.\n\n${sections.join("\n\n")}`;

  return { system, prompt };
};

export const reconcileSuggestedLabels = (
  suggestedTitles: string[],
  existingLabels: ExistingLabelLike[],
): RecipeLabelSuggestion[] => {
  const existingLabelIdByTitle = new Map<string, string>();
  for (const label of existingLabels) {
    const title = cleanLabelTitle(label.title);
    if (title && !existingLabelIdByTitle.has(title)) {
      existingLabelIdByTitle.set(title, label.id);
    }
  }

  const suggestions: RecipeLabelSuggestion[] = [];
  const seen = new Set<string>();

  for (const suggested of suggestedTitles) {
    const title = normalizeRecipeLabelTitle(suggested);
    if (!title || seen.has(title)) continue;
    seen.add(title);
    suggestions.push({
      title,
      existingLabelId: existingLabelIdByTitle.get(title) ?? null,
    });
    if (suggestions.length >= RECIPE_LABEL_SUGGESTION_MAX_COUNT) break;
  }

  return suggestions;
};

const hasContextContent = (context: RecipeLabelContext): boolean =>
  [
    context.title,
    context.description,
    context.ingredients,
    context.instructions,
  ].some((value) => typeof value === "string" && value.trim().length > 0);

/**
 * Suggest user-facing tag titles from recipe content. The local/gateway model
 * is tried first; deterministic keyword heuristics are always merged in and
 * used alone when the model is unavailable or returns unusable output.
 */
export const suggestRecipeLabels = async (
  context: RecipeLabelContext,
  existingLabelTitles: string[] = [],
): Promise<string[]> => {
  const heuristic = heuristicRecipeLabels(context);
  if (!hasContextContent(context)) return [];

  const { system, prompt } = buildRecipeLabelPrompt(
    context,
    existingLabelTitles,
  );

  let modelLabels: string[] = [];
  try {
    const llmResponse = await withLLMRetryOptional(
      "recipe_label_suggestions",
      config.ai.model.text,
      async (temperature, onStepEnd) => {
        const response = await generateText({
          system,
          model: aiProvider(config.ai.model.text, {
            requireParameters: true,
            disableReasoning: true,
          }),
          temperature,
          timeout: RECIPE_LABEL_REQUEST_TIMEOUT_MS,
          prompt,
          output: Output.object({
            schema: recipeLabelModelOutputSchema,
          }),
          onStepEnd,
        });

        if (response.totalUsage.totalTokens !== undefined) {
          metrics.llmTokensConsumed.observe(
            {
              category: "recipeLabelSuggestions",
            },
            response.totalUsage.totalTokens,
          );
        }

        return response.output;
      },
      (output) => parseRecipeLabelResponse(output).length === 0,
    );

    modelLabels = parseRecipeLabelResponse(llmResponse);
  } catch (err) {
    console.warn(
      "Recipe label suggestions unavailable from model, using keyword labels",
      err,
    );
  }

  const titles: string[] = [];
  const seen = new Set<string>();
  for (const candidate of [...modelLabels, ...heuristic]) {
    const title = normalizeRecipeLabelTitle(candidate);
    if (!title || seen.has(title)) continue;
    seen.add(title);
    titles.push(title);
    if (titles.length >= RECIPE_LABEL_SUGGESTION_MAX_COUNT) break;
  }

  return titles;
};
