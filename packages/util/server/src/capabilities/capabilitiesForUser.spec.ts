import { describe, expect, it, vi } from "vitest";

const { subscriptionsForUserMock } = vi.hoisted(() => ({
  subscriptionsForUserMock: vi.fn(),
}));

vi.mock("./subscriptionsForUser", () => ({
  subscriptionsForUser: subscriptionsForUserMock,
}));

import { capabilitiesForUser } from "./capabilitiesForUser";
import { Capabilities } from "@recipesage/util/shared";

describe("capabilitiesForUser", () => {
  it("unlocks all contributor capabilities in selfhost", async () => {
    const originalNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "selfhost";
    try {
      const capabilities = await capabilitiesForUser("any-user");

      expect(capabilities).toEqual(
        expect.arrayContaining(Object.values(Capabilities)),
      );
      expect(subscriptionsForUserMock).not.toHaveBeenCalled();
    } finally {
      process.env.NODE_ENV = originalNodeEnv;
    }
  });
});
