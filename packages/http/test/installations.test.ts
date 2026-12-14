import { describe, expect, test } from "bun:test";
import { GitHubError, type Installation, type OrgMembership } from "@cucabot/github";
import { Effect, Option } from "effect";
import { discoverInstallations } from "../src/api/installations.ts";

const installation = (id: number, login: string, accountId: number): Installation => ({
  id,
  account: { login, id: accountId, type: "Organization" },
  suspended_at: null,
});

const membership = (
  login: string,
  id: number,
  role = "member",
  state = "active",
): OrgMembership => ({ state, role, organization: { login, id } });

const userClient = (
  listed: ReadonlyArray<Installation>,
  memberships: Effect.Effect<ReadonlyArray<OrgMembership>, GitHubError>,
) => ({
  listUserInstallations: () => Effect.succeed(listed),
  listUserOrgMemberships: () => memberships,
});

const appClient = (byOrg: Record<string, Installation>, lookups: Array<string> = []) => ({
  getOrgInstallation: (org: string) => {
    lookups.push(org);
    if (org === "broken") {
      return Effect.fail(new GitHubError({ method: "GET", path: "/orgs/broken", message: "boom" }));
    }
    return Effect.succeed(Option.fromNullishOr(byOrg[org]));
  },
});

describe("discoverInstallations", () => {
  test("adds the App's installation on every org the user is a member of", async () => {
    const lookups: Array<string> = [];
    const result = await Effect.runPromise(
      discoverInstallations(
        userClient(
          [installation(1, "listed-org", 100)],
          Effect.succeed([
            membership("listed-org", 100, "admin"),
            membership("hidden-org", 200, "admin"),
            membership("other-org", 300),
            membership("no-app-org", 400),
            membership("pending-org", 500, "member", "pending"),
          ]),
        ),
        appClient(
          {
            "hidden-org": installation(2, "hidden-org", 200),
            "other-org": installation(3, "other-org", 300),
            "pending-org": installation(5, "pending-org", 500),
          },
          lookups,
        ),
      ),
    );
    expect(result.installations.map((value) => value.id)).toEqual([1, 2, 3]);
    expect(lookups.toSorted()).toEqual(["hidden-org", "no-app-org", "other-org"]);
    expect(Object.fromEntries(result.orgRoles)).toEqual({
      100: "admin",
      200: "admin",
      300: "member",
      400: "member",
    });
  });

  test("fails instead of dropping orgs when a membership or installation lookup fails", async () => {
    const listed = [installation(1, "listed-org", 100)];
    const failedMemberships = await Effect.runPromiseExit(
      discoverInstallations(
        userClient(
          listed,
          Effect.fail(
            new GitHubError({ method: "GET", path: "/user/memberships/orgs", message: "no" }),
          ),
        ),
        appClient({}),
      ),
    );
    expect(failedMemberships._tag).toBe("Failure");

    const failedLookup = await Effect.runPromiseExit(
      discoverInstallations(
        userClient(listed, Effect.succeed([membership("broken", 900)])),
        appClient({}),
      ),
    );
    expect(failedLookup._tag).toBe("Failure");
  });
});
