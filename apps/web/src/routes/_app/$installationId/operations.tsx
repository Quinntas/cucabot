import { formatTimestamp, queryKeys } from "@cucabot/client";
import type {
  AuditEntryView,
  InstallationSettings,
  SpendStatusView,
  WebhookDeliveryView,
} from "@cucabot/contract";
import { Badge } from "@cucabot/ui/components/badge";
import { Button } from "@cucabot/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@cucabot/ui/components/card";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@cucabot/ui/components/field";
import { Input } from "@cucabot/ui/components/input";
import { Label } from "@cucabot/ui/components/label";
import { Progress } from "@cucabot/ui/components/progress";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@cucabot/ui/components/select";
import { Spinner } from "@cucabot/ui/components/spinner";
import { Switch } from "@cucabot/ui/components/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@cucabot/ui/components/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@cucabot/ui/components/tabs";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { History, RotateCw, Wallet, Webhook } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { AdminButton } from "#components/admin-button";
import { Page, PageHeader } from "#components/page";
import { EmptyState } from "#components/states";

export const Route = createFileRoute("/_app/$installationId/operations")({
  loader: ({ context, params }) =>
    context.queryClient.ensureQueryData(context.queries.spend(params.installationId)),
  head: () => ({ meta: [{ title: "Operations · cucabot" }] }),
  component: OperationsPage,
});

const usd = (value: number) =>
  new Intl.NumberFormat("en", { style: "currency", currency: "USD" }).format(value);

const SPEND_BADGE: Record<SpendStatusView["state"], { label: string; className: string }> = {
  uncapped: { label: "No cap", className: "" },
  ok: { label: "Within budget", className: "border-transparent bg-success/15 text-success" },
  warning: { label: "Near the cap", className: "border-transparent bg-warning/15 text-warning" },
  over: {
    label: "Over the cap",
    className: "border-transparent bg-destructive/15 text-destructive",
  },
};

function SpendTab({ installationId }: { readonly installationId: number }) {
  const { api, queries, isAdmin } = Route.useRouteContext();
  const queryClient = useQueryClient();
  const spend = useSuspenseQuery(queries.spend(installationId)).data;
  const settings = useQuery(queries.settings(installationId)).data;
  const current = settings?.settings.spend;
  const [cap, setCap] = useState<string | null>(null);
  const [warn, setWarn] = useState<string | null>(null);
  const [overCap, setOverCap] = useState<"downgrade" | "pause" | null>(null);

  const capText = cap ?? (current === undefined ? "" : String(current.monthlyCapUsd));
  const warnText = warn ?? String(current?.warnPercent ?? spend.warnPercent);
  const overCapValue = overCap ?? current?.overCap ?? spend.overCap;
  const capNumber = capText.trim() === "" ? null : Number(capText);
  const warnNumber = Number(warnText);
  const valid =
    (capNumber === null || (Number.isFinite(capNumber) && capNumber > 0)) &&
    Number.isInteger(warnNumber) &&
    warnNumber >= 1 &&
    warnNumber <= 100;

  const save = useMutation({
    mutationFn: async () => {
      if (settings === undefined) {
        throw new Error("Settings are still loading");
      }
      const { spend: _previous, ...rest } = settings.settings;
      const next: InstallationSettings =
        capNumber === null
          ? rest
          : {
              ...rest,
              spend: { monthlyCapUsd: capNumber, warnPercent: warnNumber, overCap: overCapValue },
            };
      await api.updateSettings(installationId, next);
    },
    onSuccess: async () => {
      setCap(null);
      setWarn(null);
      setOverCap(null);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.settingsAll(installationId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.spend(installationId) }),
      ]);
      toast.success(capNumber === null ? "Spend cap removed" : "Spend cap saved");
    },
    onError: (error) => toast.error(error.message),
  });

  const badge = SPEND_BADGE[spend.state];
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            This month's LLM spend
            <Badge variant="outline" className={badge.className}>
              {badge.label}
            </Badge>
          </CardTitle>
          <CardDescription>
            Estimated from token usage since {new Date(spend.since).toLocaleDateString()} (UTC).
            Your provider's bill is the source of truth.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <div className="text-3xl font-semibold tabular-nums">
            {usd(spend.spentUsd)}
            {spend.capUsd === null ? null : (
              <span className="text-base font-normal text-muted-foreground">
                {" "}
                of {usd(spend.capUsd)}
              </span>
            )}
          </div>
          {spend.ratio === null ? null : (
            <Progress
              value={Math.min(100, spend.ratio * 100)}
              aria-label="Share of the monthly cap spent"
            />
          )}
          {spend.state === "over" ? (
            <p className="text-sm text-destructive">
              {spend.overCap === "pause"
                ? "LLM work is paused until the month resets or the cap is raised."
                : "Reviews use the fast model until the month resets or the cap is raised."}
            </p>
          ) : null}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Monthly cap</CardTitle>
          <CardDescription>
            Applies to every repository in this installation. Leave the cap empty for no limit.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (valid) {
                save.mutate();
              }
            }}
          >
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="spend-cap">Cap (USD per month)</FieldLabel>
                <Input
                  id="spend-cap"
                  inputMode="decimal"
                  placeholder="No cap"
                  value={capText}
                  disabled={!isAdmin}
                  onChange={(event) => setCap(event.target.value)}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="spend-warn">Warn at (% of the cap)</FieldLabel>
                <Input
                  id="spend-warn"
                  inputMode="numeric"
                  value={warnText}
                  disabled={!isAdmin}
                  onChange={(event) => setWarn(event.target.value)}
                />
                <FieldDescription>Shows a banner across the dashboard.</FieldDescription>
              </Field>
              <Field>
                <FieldLabel htmlFor="spend-over">Over the cap</FieldLabel>
                <Select
                  value={overCapValue}
                  disabled={!isAdmin}
                  onValueChange={(value) => setOverCap(value === "pause" ? "pause" : "downgrade")}
                >
                  <SelectTrigger id="spend-over">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="downgrade">Switch to the fast model</SelectItem>
                    <SelectItem value="pause">Pause LLM work</SelectItem>
                  </SelectContent>
                </Select>
              </Field>
              <div>
                <AdminButton
                  isAdmin={isAdmin}
                  type="submit"
                  size="sm"
                  disabled={!valid || save.isPending || settings === undefined}
                >
                  {save.isPending ? <Spinner className="size-3.5" /> : null}
                  Save
                </AdminButton>
              </div>
            </FieldGroup>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}

const deliveryName = (delivery: WebhookDeliveryView) =>
  delivery.action === null ? delivery.event : `${delivery.event}.${delivery.action}`;

function WebhooksTab({ installationId }: { readonly installationId: number }) {
  const { api, queries, isAdmin } = Route.useRouteContext();
  const queryClient = useQueryClient();
  const [failedOnly, setFailedOnly] = useState(true);
  const deliveries = useQuery({ ...queries.webhookDeliveries(installationId), enabled: isAdmin });
  const redeliver = useMutation({
    mutationFn: (delivery: WebhookDeliveryView) =>
      api.redeliverWebhook(installationId, delivery.id),
    onSuccess: async (_result, delivery) => {
      toast.success(`Asked GitHub to redeliver ${deliveryName(delivery)}`);
      await queryClient.invalidateQueries({
        queryKey: queryKeys.webhookDeliveries(installationId),
      });
    },
    onError: (error) => toast.error(error.message),
  });

  if (!isAdmin) {
    return (
      <EmptyState
        icon={Webhook}
        title="Admins only"
        description="Ask an admin to check webhook deliveries."
      />
    );
  }
  if (deliveries.isPending) {
    return <Spinner />;
  }
  if (deliveries.isError) {
    return (
      <EmptyState
        icon={Webhook}
        title="Cannot load webhook deliveries"
        description={deliveries.error.message}
      />
    );
  }
  const rows = deliveries.data.filter((delivery) => !failedOnly || !delivery.ok);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Recent webhook deliveries</CardTitle>
        <CardDescription>
          From the GitHub App's most recent 100 deliveries. The worker also replays missed pull
          request events every hour.
        </CardDescription>
        <div className="flex items-center gap-2 text-sm">
          <Switch id="failed-only" checked={failedOnly} onCheckedChange={setFailedOnly} />
          <Label htmlFor="failed-only">Failed only</Label>
        </div>
      </CardHeader>
      <CardContent>
        {rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {failedOnly ? "No failed deliveries. 🎉" : "No recent deliveries."}
          </p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Event</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Delivered</TableHead>
                <TableHead className="text-right">Action</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((delivery) => (
                <TableRow key={delivery.id}>
                  <TableCell className="font-mono text-xs">
                    {deliveryName(delivery)}
                    {delivery.redelivery ? (
                      <Badge variant="outline" className="ml-2">
                        redelivery
                      </Badge>
                    ) : null}
                  </TableCell>
                  <TableCell>
                    <Badge
                      variant="outline"
                      className={
                        delivery.ok
                          ? "border-transparent bg-success/15 text-success"
                          : "border-transparent bg-destructive/15 text-destructive"
                      }
                    >
                      {delivery.statusCode === 0 ? delivery.status : delivery.statusCode}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    {formatTimestamp(delivery.deliveredAt)}
                  </TableCell>
                  <TableCell className="text-right">
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={redeliver.isPending}
                      onClick={() => redeliver.mutate(delivery)}
                    >
                      <RotateCw />
                      Redeliver
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

const describeAudit = (entry: AuditEntryView): string => {
  const changed = entry.details["changed"];
  return Array.isArray(changed) && changed.length > 0
    ? changed.slice(0, 6).join(", ") + (changed.length > 6 ? ` +${changed.length - 6} more` : "")
    : "";
};

function AuditTab({ installationId }: { readonly installationId: number }) {
  const { api, isAdmin } = Route.useRouteContext();
  const log = useInfiniteQuery({
    queryKey: queryKeys.auditLog(installationId),
    queryFn: ({ pageParam }) => api.auditLog(installationId, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.nextBefore ?? undefined,
    enabled: isAdmin,
  });
  if (!isAdmin) {
    return (
      <EmptyState
        icon={History}
        title="Admins only"
        description="Ask an admin for the audit log."
      />
    );
  }
  if (log.isPending) {
    return <Spinner />;
  }
  if (log.isError) {
    return (
      <EmptyState
        icon={History}
        title="Cannot load the audit log"
        description={log.error.message}
      />
    );
  }
  const entries = log.data.pages.flatMap((page) => page.entries);
  if (entries.length === 0) {
    return (
      <EmptyState
        icon={History}
        title="No changes yet"
        description="Changes to settings, secrets, credentials, members, and repositories show up here."
      />
    );
  }
  return (
    <Card>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>When</TableHead>
              <TableHead>Who</TableHead>
              <TableHead>Action</TableHead>
              <TableHead>Target</TableHead>
              <TableHead>Changed</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {entries.map((entry) => (
              <TableRow key={entry.id}>
                <TableCell className="whitespace-nowrap text-muted-foreground">
                  {formatTimestamp(entry.createdAt)}
                </TableCell>
                <TableCell>{entry.actorName}</TableCell>
                <TableCell className="font-mono text-xs">{entry.action}</TableCell>
                <TableCell className="max-w-48 truncate">{entry.target ?? "-"}</TableCell>
                <TableCell className="max-w-72 truncate font-mono text-xs text-muted-foreground">
                  {describeAudit(entry)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {log.hasNextPage ? (
          <div className="mt-3 flex justify-center">
            <Button
              size="sm"
              variant="outline"
              disabled={log.isFetchingNextPage}
              onClick={() => void log.fetchNextPage()}
            >
              {log.isFetchingNextPage ? <Spinner className="size-3.5" /> : null}
              Load older
            </Button>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

function OperationsPage() {
  const { installationId } = Route.useParams();
  return (
    <Page>
      <PageHeader
        title="Operations"
        description="LLM spend, webhook deliveries, and a log of who changed what."
      />
      <Tabs defaultValue="spend">
        <TabsList>
          <TabsTrigger value="spend">
            <Wallet />
            Spend
          </TabsTrigger>
          <TabsTrigger value="webhooks">
            <Webhook />
            Webhooks
          </TabsTrigger>
          <TabsTrigger value="audit">
            <History />
            Audit log
          </TabsTrigger>
        </TabsList>
        <TabsContent value="spend">
          <SpendTab installationId={installationId} />
        </TabsContent>
        <TabsContent value="webhooks">
          <WebhooksTab installationId={installationId} />
        </TabsContent>
        <TabsContent value="audit">
          <AuditTab installationId={installationId} />
        </TabsContent>
      </Tabs>
    </Page>
  );
}
