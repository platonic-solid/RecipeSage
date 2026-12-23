import { capabilitiesForSubscription } from "./capabilitiesForSubscription";
import { SubscriptionModelName } from "./constants";
import { subscriptionsForUser } from "./subscriptionsForUser";
import { Capabilities } from "@recipesage/util/shared";

export const capabilitiesForUser = async (userId: string) => {
  if (process.env.NODE_ENV === "selfhost") {
    // Contributor capabilities gate hosted-service features. A self-hosted
    // install has no hosted service or subscriber tier, so unlock them all.
    return Object.values(Capabilities);
  }

  const activeSubscriptions = await subscriptionsForUser(userId);

  return activeSubscriptions.reduce<Capabilities[]>(
    (acc, activeSubscription) => {
      const capabilities = capabilitiesForSubscription(
        activeSubscription.name as SubscriptionModelName,
      );
      return [...acc, ...capabilities];
    },
    [],
  );
};
