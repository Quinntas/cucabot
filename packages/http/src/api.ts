import { Layer } from "effect";
import { AdminRoutes } from "./api/admin.ts";
import { CredentialRoutes } from "./api/credentials.ts";
import { GuidelineRoutes } from "./api/guidelines.ts";
import { InstallationRoutes } from "./api/installations.ts";
import { MemberRoutes } from "./api/members.ts";
import { MemoryRoutes } from "./api/memories.ts";
import { ReviewRoutes } from "./api/reviews.ts";
import { SettingsRoutes } from "./api/settings.ts";

export {
  connectErrorPage,
  modelsReturnUrl,
  allowWithinWindow,
  newlyEnabledGatedFeatures,
} from "./api/shared.ts";

/** REST API for the dashboard: installations, repositories, credentials, settings, guidelines, memory, members, insights. */
export const ApiRoutes = Layer.mergeAll(
  InstallationRoutes,
  SettingsRoutes,
  CredentialRoutes,
  MemoryRoutes,
  GuidelineRoutes,
  MemberRoutes,
  ReviewRoutes,
  AdminRoutes,
);
