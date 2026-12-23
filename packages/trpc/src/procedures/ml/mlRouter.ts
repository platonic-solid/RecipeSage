import { router } from "../../trpc";
import { getRecipeFromOCR } from "./getRecipeFromOCR";
import { getRecipeFromPDF } from "./getRecipeFromPDF";
import { getRecipeFromText } from "./getRecipeFromText";
import { getNutritionFromText } from "./getNutritionFromText";
import { suggestRecipeLabels } from "./suggestRecipeLabels";

export const mlRouter = router({
  getRecipeFromOCR,
  getRecipeFromPDF,
  getRecipeFromText,
  getNutritionFromText,
  suggestRecipeLabels,
});
