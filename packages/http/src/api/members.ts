import { AddMemberInput, UpdateMemberRoleInput } from "@cucabot/contract";
import { Effect, Layer } from "effect";
import { respond } from "../respond.ts";
import { InstallationParams, MemberParams, InviteParams, body, makeApiContext } from "./shared.ts";

/** Organization members and invites. */
export const MemberRoutes = Layer.effectDiscard(
  Effect.gen(function* () {
    const { router, tenancy, entitlements, authorize } = yield* makeApiContext;

    yield* router.add(
      "GET",
      "/api/installations/:id/members",
      respond(
        Effect.gen(function* () {
          const { params } = yield* authorize(InstallationParams);
          const [members, invites] = yield* Effect.all([
            tenancy.listMembers(params.id),
            tenancy.listInvites(params.id),
          ]);
          return { members, invites };
        }),
      ),
    );

    yield* router.add(
      "POST",
      "/api/installations/:id/members",
      respond(
        Effect.gen(function* () {
          const { params, session } = yield* authorize(InstallationParams, "admin");
          const input = yield* body(AddMemberInput);
          const normalizedEmail = input.email.trim().toLowerCase();
          const [members, invites] = yield* Effect.all([
            tenancy.listMembers(params.id),
            tenancy.listInvites(params.id),
          ]);
          const alreadyExists =
            members.some((member) => member.email.toLowerCase() === normalizedEmail) ||
            invites.some((invite) => invite.email.toLowerCase() === normalizedEmail);
          if (!alreadyExists) {
            yield* entitlements.checkMemberLimit(params.id);
          }
          return yield* tenancy.addOrInviteMember(
            params.id,
            input.email,
            input.role,
            session.userId,
          );
        }),
        201,
      ),
    );

    yield* router.add(
      "PATCH",
      "/api/installations/:id/members/:userId",
      respond(
        Effect.gen(function* () {
          const { params } = yield* authorize(MemberParams, "admin");
          const input = yield* body(UpdateMemberRoleInput);
          yield* tenancy.updateMemberRole(params.id, params.userId, input.role);
          return { updated: true };
        }),
      ),
    );

    yield* router.add(
      "DELETE",
      "/api/installations/:id/members/:userId",
      respond(
        authorize(MemberParams, "admin").pipe(
          Effect.flatMap(({ params }) => tenancy.removeMember(params.id, params.userId)),
          Effect.as({ deleted: true }),
        ),
      ),
    );

    yield* router.add(
      "DELETE",
      "/api/installations/:id/invites/:inviteId",
      respond(
        authorize(InviteParams, "admin").pipe(
          Effect.flatMap(({ params }) => tenancy.deleteInvite(params.id, params.inviteId)),
          Effect.as({ deleted: true }),
        ),
      ),
    );
  }),
);
