import { prisma } from "@recipesage/prisma";
import {
  recipeLabelContextSchema,
  recipeLabelSuggestionsSchema,
  reconcileSuggestedLabels,
  suggestRecipeLabels as generateRecipeLabelSuggestions,
} from "@recipesage/util/server/ml";
import { authenticatedProcedure } from "../../trpc";

export const suggestRecipeLabels = authenticatedProcedure
  .meta({
    openapi: {
      method: "POST",
      path: "/ml/suggestRecipeLabels",
      tags: ["ml"],
      summary:
        "Suggest labels for a recipe using the configured local AI model with a deterministic keyword fallback",
      protect: true,
    },
  })
  .input(recipeLabelContextSchema)
  .output(recipeLabelSuggestionsSchema)
  .mutation(async ({ ctx, input }) => {
    const existingLabels = await prisma.label.findMany({
      where: {
        userId: ctx.session.userId,
      },
      select: {
        id: true,
        title: true,
      },
      orderBy: {
        title: "asc",
      },
    });

    const suggestedTitles = await generateRecipeLabelSuggestions(
      input,
      existingLabels.map((label) => label.title),
    );

    return {
      suggestions: reconcileSuggestedLabels(suggestedTitles, existingLabels),
    };
  });
