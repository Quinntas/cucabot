import { createApi, createCucabotAuthClient, createQueries } from "@cucabot/client";

/**
 * Browser-side services. The API lives behind the same origin (`/api/*` is
 * proxied by `routes/api/$.ts`), so relative URLs and first-party cookies work.
 */
export const api = createApi("");
export const queries = createQueries(api);
export const authClient = createCucabotAuthClient();

export interface Services {
  readonly api: typeof api;
  readonly queries: typeof queries;
  readonly authClient: typeof authClient;
}

export const services: Services = { api, queries, authClient };
