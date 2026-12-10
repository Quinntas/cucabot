import { AddMemberInput, UpdateMemberRoleInput } from "@cucabot/contract";
import { Effect, Layer } from "effect";
import { respond } from "../respond.ts";
import { InstallationParams, MemberParams, InviteParams, body, makeApiContext } from "./shared.ts";

/** Organization members and invites. */
export const MemberRoutes = Layer.effectDiscard(
  Effect.gen(function* () {
    const { router, tenancy, entitlements, authorize, audit } = yield* makeApiContext;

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
          const result = yield* tenancy.addOrInviteMember(
            params.id,
            input.email,
            input.role,
            session.userId,
          );
          yield* audit(session, {
            installationId: params.id,
            action: "member.invite",
            target: normalizedEmail,
            details: { role: input.role },
          });
          return result;
        }),
        201,
      ),
    );

    yield* router.add(
      "PATCH",
      "/api/installations/:id/members/:userId",
      respond(
        Effect.gen(function* () {
          const { params, session } = yield* authorize(MemberParams, "admin");
          const input = yield* body(UpdateMemberRoleInput);
          yield* tenancy.updateMemberRole(params.id, params.userId, input.role);
          yield* audit(session, {
            installationId: params.id,
            action: "member.role",
            target: params.userId,
            details: { role: input.role },
          });
          return { updated: true };
        }),
      ),
    );

    yield* router.add(
      "DELETE",
      "/api/installations/:id/members/:userId",
      respond(
        Effect.gen(function* () {
          const { params, session } = yield* authorize(MemberParams, "admin");
          yield* tenancy.removeMember(params.id, params.userId);
          yield* audit(session, {
            installationId: params.id,
            action: "member.remove",
            target: params.userId,
          });
          return { deleted: true };
        }),
      ),
    );

    yield* router.add(
      "DELETE",
      "/api/installations/:id/invites/:inviteId",
      respond(
        Effect.gen(function* () {
          const { params, session } = yield* authorize(InviteParams, "admin");
          yield* tenancy.deleteInvite(params.id, params.inviteId);
          yield* audit(session, {
            installationId: params.id,
            action: "invite.revoke",
            target: params.inviteId,
          });
          return { deleted: true };
        }),
      ),
    );
  }),
);
