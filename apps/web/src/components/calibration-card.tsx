import { queryKeys } from "@cucabot/client";
import {
  type CalibrationSuggestionView,
  defaultRepoConfig,
  type OverviewView,
  RepoConfig,
  type Sensitivity,
} from "@cucabot/contract";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@cucabot/ui/components/card";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Option, Schema } from "effect";
import { BellOff, SlidersHorizontal } from "lucide-react";
import { toast } from "sonner";
import { AdminButton } from "#components/admin-button";
import type { Services } from "#lib/services";

const decodeConfig = Schema.decodeUnknownOption(RepoConfig);

const SENSITIVITY_STEPS: ReadonlyArray<Sensitivity> = ["low", "medium", "high"];

const shiftSensitivity = (current: Sensitivity, direction: -1 | 1): Sensitivity =>
  SENSITIVITY_STEPS[
    Math.min(
      SENSITIVITY_STEPS.length - 1,
      Math.max(0, SENSITIVITY_STEPS.indexOf(current) + direction),
    )
  ] ?? current;

function AcceptanceRow({
  label,
  rate,
  actedOn,
  dismissed,
  total,
}: {
  readonly label: string;
  readonly rate: number | null;
  readonly actedOn: number;
  readonly dismissed: number;
  readonly total: number;
}) {
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between gap-2 text-sm">
        <span className="capitalize">{label}</span>
        <span className="font-mono text-xs text-muted-foreground tabular-nums">
          {rate === null
            ? `${total} open`
            : `${Math.round(rate * 100)}% (${actedOn}/${actedOn + dismissed})`}
        </span>
      </div>
      {rate === null ? null : (
        <div className="h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden>
          <div className="h-full rounded-full bg-primary" style={{ width: `${rate * 100}%` }} />
        </div>
      )}
    </div>
  );
}

/**
 * Severity calibration: acceptance by category and severity for the current scope,
 * with one-click fixes for what the numbers suggest (mute a noisy category, or move
 * sensitivity a step). Changes save to the scope the Overview is filtered to.
 */
export function CalibrationCard({
  installationId,
  repoId,
  data,
  api,
  queries,
  isAdmin,
}: {
  readonly installationId: number;
  readonly repoId: number | undefined;
  readonly data: OverviewView;
  readonly api: Services["api"];
  readonly queries: Services["queries"];
  readonly isAdmin: boolean;
}) {
  const queryClient = useQueryClient();
  const apply = useMutation({
    mutationFn: async (suggestion: CalibrationSuggestionView) => {
      const scoped = await queryClient.fetchQuery(queries.settings(installationId, repoId));
      const config = Option.getOrElse(
        decodeConfig(scoped.effective.defaults ?? {}),
        () => defaultRepoConfig,
      );
      const ownReviews = scoped.settings.defaults?.["reviews"];
      const sensitivity =
        suggestion.kind === "mute_category"
          ? config.reviews.sensitivity
          : shiftSensitivity(
              config.reviews.sensitivity,
              suggestion.kind === "lower_sensitivity" ? -1 : 1,
            );
      const reviews = {
        ...(typeof ownReviews === "object" && ownReviews !== null ? ownReviews : {}),
        ...(suggestion.kind === "mute_category"
          ? {
              mutedCategories: [
                ...new Set([...config.reviews.mutedCategories, suggestion.category]),
              ],
            }
          : { sensitivity }),
      };
      await api.updateSettings(
        installationId,
        { ...scoped.settings, defaults: { ...scoped.settings.defaults, reviews } },
        repoId,
      );
      return suggestion.kind === "mute_category"
        ? `Muted ${suggestion.category} findings`
        : `Sensitivity set to ${sensitivity}`;
    },
    onSuccess: async (message) => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.settingsAll(installationId) });
      toast.success(message);
    },
    onError: (error) => toast.error(error.message),
  });

  const categories = data.categoryAcceptance ?? [];
  const severities = data.severityAcceptance ?? [];
  const suggestions = data.calibration ?? [];

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Calibration</CardTitle>
        <CardDescription>
          How often the team acts on findings, to spot noisy categories and severities.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        {suggestions.length === 0 ? null : (
          <ul className="flex flex-col gap-2" aria-label="Calibration suggestions">
            {suggestions.map((suggestion) => (
              <li
                key={suggestion.kind === "mute_category" ? suggestion.category : suggestion.kind}
                className="flex flex-col gap-2 rounded-md border bg-muted/40 p-3 text-sm"
              >
                <span>{suggestion.reason}</span>
                <AdminButton
                  isAdmin={isAdmin}
                  size="sm"
                  variant="outline"
                  className="self-start"
                  disabled={apply.isPending}
                  onClick={() => apply.mutate(suggestion)}
                >
                  {suggestion.kind === "mute_category" ? (
                    <>
                      <BellOff className="size-3.5" /> Mute {suggestion.category}
                    </>
                  ) : (
                    <>
                      <SlidersHorizontal className="size-3.5" />
                      {suggestion.kind === "lower_sensitivity"
                        ? "Lower sensitivity"
                        : "Raise sensitivity"}
                    </>
                  )}
                </AdminButton>
              </li>
            ))}
          </ul>
        )}
        {categories.length === 0 ? null : (
          <section className="flex flex-col gap-2.5">
            <h3 className="eyebrow">By category</h3>
            {categories.slice(0, 8).map((item) => (
              <AcceptanceRow
                key={item.category}
                label={item.category}
                rate={item.acceptanceRate}
                actedOn={item.actedOn}
                dismissed={item.dismissed}
                total={item.total}
              />
            ))}
          </section>
        )}
        {severities.length === 0 ? null : (
          <section className="flex flex-col gap-2.5">
            <h3 className="eyebrow">By severity</h3>
            {severities.map((item) => (
              <AcceptanceRow
                key={item.severity}
                label={item.severity}
                rate={item.acceptanceRate}
                actedOn={item.actedOn}
                dismissed={item.dismissed}
                total={item.total}
              />
            ))}
          </section>
        )}
      </CardContent>
    </Card>
  );
}
