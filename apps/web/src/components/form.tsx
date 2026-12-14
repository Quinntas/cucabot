import { type ModelVariants, PROVIDER_MODELS, type ProviderId } from "@cucabot/contract";
import { Badge } from "@cucabot/ui/components/badge";
import { Button } from "@cucabot/ui/components/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@cucabot/ui/components/field";
import { Input } from "@cucabot/ui/components/input";
import { Popover, PopoverContent, PopoverTrigger } from "@cucabot/ui/components/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@cucabot/ui/components/select";
import { Separator } from "@cucabot/ui/components/separator";
import { Switch } from "@cucabot/ui/components/switch";
import { Textarea } from "@cucabot/ui/components/textarea";
import { createFormHook, createFormHookContexts } from "@tanstack/react-form";
import { Predicate } from "effect";
import { Check, ChevronsUpDown, Plus, Search, X } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import { type ModelTier, ModelVariantPicker } from "./model-variant-picker.tsx";

export const { fieldContext, formContext, useFieldContext, useFormContext } =
  createFormHookContexts();

/** Normalises TanStack Form / Standard Schema errors for `FieldError`. */
const toMessages = (errors: ReadonlyArray<unknown>) =>
  errors.map((error) => ({
    message: Predicate.isString(error)
      ? error
      : Predicate.hasProperty(error, "message") && Predicate.isString(error.message)
        ? error.message
        : "Invalid value",
  }));

interface BaseFieldProps {
  readonly label: string;
  readonly description?: string;
  /** Rendered at the end of the label row (e.g. a model variant picker). */
  readonly labelAction?: ReactNode;
}

function FieldShell({
  label,
  description,
  labelAction,
  children,
  orientation = "vertical",
}: BaseFieldProps & {
  readonly children: React.ReactNode;
  readonly orientation?: "vertical" | "horizontal";
}) {
  const field = useFieldContext<unknown>();
  const invalid = field.state.meta.isTouched && field.state.meta.errors.length > 0;
  return (
    <Field data-invalid={invalid} orientation={orientation}>
      {orientation === "horizontal" ? (
        <>
          <div className="flex flex-1 flex-col gap-1">
            <FieldLabel htmlFor={field.name}>{label}</FieldLabel>
            {description === undefined ? null : <FieldDescription>{description}</FieldDescription>}
          </div>
          {children}
        </>
      ) : (
        <>
          {labelAction === undefined ? (
            <FieldLabel htmlFor={field.name}>{label}</FieldLabel>
          ) : (
            <div className="flex min-h-5 items-center justify-between gap-2">
              <FieldLabel htmlFor={field.name}>{label}</FieldLabel>
              {labelAction}
            </div>
          )}
          {children}
          {invalid ? (
            <FieldError errors={toMessages(field.state.meta.errors)} />
          ) : description === undefined ? null : (
            <FieldDescription>{description}</FieldDescription>
          )}
        </>
      )}
    </Field>
  );
}

function TextField({
  label,
  description,
  placeholder,
  type = "text",
}: BaseFieldProps & {
  readonly placeholder?: string;
  readonly type?: "text" | "password" | "url" | "email";
}) {
  const field = useFieldContext<string>();
  return (
    <FieldShell label={label} {...(description === undefined ? {} : { description })}>
      <Input
        id={field.name}
        name={field.name}
        type={type}
        autoComplete={type === "password" ? "off" : undefined}
        placeholder={placeholder}
        value={field.state.value}
        onBlur={field.handleBlur}
        onChange={(event) => field.handleChange(event.target.value)}
        aria-invalid={field.state.meta.isTouched && field.state.meta.errors.length > 0}
      />
    </FieldShell>
  );
}

function NumberField({
  label,
  description,
  min,
  max,
  step = 1,
}: BaseFieldProps & {
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
}) {
  const field = useFieldContext<number>();
  return (
    <FieldShell label={label} {...(description === undefined ? {} : { description })}>
      <Input
        id={field.name}
        name={field.name}
        type="number"
        min={min}
        max={max}
        step={step}
        value={String(field.state.value)}
        onBlur={field.handleBlur}
        onChange={(event) => {
          const parsed = Number(event.target.value);
          if (!Number.isNaN(parsed)) {
            field.handleChange(parsed);
          }
        }}
      />
    </FieldShell>
  );
}

function TextareaField({
  label,
  description,
  placeholder,
  rows = 4,
}: BaseFieldProps & { readonly placeholder?: string; readonly rows?: number }) {
  const field = useFieldContext<string>();
  return (
    <FieldShell label={label} {...(description === undefined ? {} : { description })}>
      <Textarea
        id={field.name}
        name={field.name}
        rows={rows}
        placeholder={placeholder}
        className="font-mono text-[13px]"
        value={field.state.value}
        onBlur={field.handleBlur}
        onChange={(event) => field.handleChange(event.target.value)}
      />
    </FieldShell>
  );
}

function TagListField({
  label,
  description,
  placeholder,
}: BaseFieldProps & { readonly placeholder?: string }) {
  const field = useFieldContext<ReadonlyArray<string>>();
  const [draft, setDraft] = useState("");
  const addItems = (raw: string) => {
    const incoming = splitList(raw);
    if (incoming.length === 0) {
      return;
    }
    const existing = new Set(field.state.value);
    const next = [...field.state.value];
    for (const item of incoming) {
      if (!existing.has(item)) {
        next.push(item);
        existing.add(item);
      }
    }
    field.handleChange(next);
    setDraft("");
  };
  const removeItem = (target: string) => {
    field.handleChange(field.state.value.filter((item) => item !== target));
  };
  return (
    <FieldShell label={label} {...(description === undefined ? {} : { description })}>
      <div className="flex flex-col gap-2">
        <div className="flex gap-2">
          <Input
            id={field.name}
            placeholder={placeholder}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === ",") {
                event.preventDefault();
                addItems(draft);
              }
            }}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="shrink-0"
            disabled={draft.trim() === ""}
            onClick={() => addItems(draft)}
          >
            <Plus className="size-3.5" />
            Add
          </Button>
        </div>
        {field.state.value.length === 0 ? null : (
          <div className="flex flex-wrap gap-1.5">
            {field.state.value.map((item) => (
              <Badge key={item} variant="secondary" className="gap-1 pr-1 font-mono text-xs">
                {item}
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  className="size-4 rounded-xs p-0 text-muted-foreground hover:bg-transparent hover:text-foreground"
                  aria-label={`Remove ${item}`}
                  onClick={() => removeItem(item)}
                >
                  <X className="size-3" />
                </Button>
              </Badge>
            ))}
          </div>
        )}
      </div>
    </FieldShell>
  );
}

function SwitchField({ label, description }: BaseFieldProps) {
  const field = useFieldContext<boolean>();
  return (
    <FieldShell
      label={label}
      orientation="horizontal"
      {...(description === undefined ? {} : { description })}
    >
      <Switch
        id={field.name}
        checked={field.state.value}
        onCheckedChange={(checked) => field.handleChange(checked)}
      />
    </FieldShell>
  );
}

export interface SelectOption {
  readonly value: string;
  readonly label: string;
}

function SelectField({
  label,
  description,
  options,
}: BaseFieldProps & { readonly options: ReadonlyArray<SelectOption> }) {
  const field = useFieldContext<string>();
  return (
    <FieldShell label={label} {...(description === undefined ? {} : { description })}>
      <Select value={field.state.value} onValueChange={(value) => field.handleChange(value)}>
        <SelectTrigger id={field.name} className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </FieldShell>
  );
}

/** Searchable model dropdown with curated provider suggestions + free-text custom model support. */
function ModelComboboxField({
  label,
  description,
  labelAction,
  provider,
  tier = "review",
  allowEmpty = false,
  placeholder = "Select or type a model ID",
}: BaseFieldProps & {
  readonly provider: ProviderId;
  readonly tier?: "review" | "fast";
  readonly allowEmpty?: boolean;
  readonly placeholder?: string;
}) {
  const field = useFieldContext<string>();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const suggestions = useMemo(() => {
    const all = PROVIDER_MODELS[provider];
    const preferred = all.filter((item) => item.tier === tier || item.tier === "both");
    const rest = all.filter((item) => item.tier !== tier && item.tier !== "both");
    const ordered = [...preferred, ...rest];
    const needle = query.trim().toLowerCase();
    return needle === ""
      ? ordered
      : ordered.filter(
          (item) =>
            item.id.toLowerCase().includes(needle) ||
            item.label.toLowerCase().includes(needle) ||
            item.note.toLowerCase().includes(needle),
        );
  }, [provider, tier, query]);

  const trimmed = query.trim();
  const exactMatch = suggestions.some((item) => item.id === trimmed);
  const selectedSuggestion = PROVIDER_MODELS[provider].find(
    (item) => item.id === field.state.value,
  );

  return (
    <FieldShell
      label={label}
      labelAction={labelAction}
      {...(description === undefined ? {} : { description })}
    >
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            id={field.name}
            type="button"
            variant="outline"
            aria-expanded={open}
            aria-haspopup="listbox"
            className="w-full justify-between font-normal"
          >
            <span className="truncate font-mono text-[13px]">
              {field.state.value === "" ? (
                <span className="font-sans text-muted-foreground">{placeholder}</span>
              ) : selectedSuggestion !== undefined ? (
                <span>
                  <span className="font-sans font-medium">{selectedSuggestion.label}</span>
                  <span className="ml-1.5 text-xs text-muted-foreground">
                    {selectedSuggestion.id}
                  </span>
                </span>
              ) : (
                field.state.value
              )}
            </span>
            <ChevronsUpDown className="ml-2 size-4 shrink-0 text-muted-foreground" />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-80 p-0">
          <div className="relative p-2">
            <Search className="pointer-events-none absolute top-1/2 left-4.5 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              type="text"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search or enter custom model ID…"
              aria-label="Search or enter custom model ID"
              className="h-8 pl-8"
              onKeyDown={(event) => {
                if (event.key === "Enter" && trimmed !== "") {
                  event.preventDefault();
                  field.handleChange(trimmed);
                  setQuery("");
                  setOpen(false);
                }
              }}
            />
          </div>
          <Separator />
          <div className="max-h-64 overflow-y-auto p-1">
            {allowEmpty && field.state.value !== "" ? (
              <Button
                type="button"
                variant="ghost"
                className="h-auto w-full justify-between px-2.5 py-2 text-left text-xs font-normal text-muted-foreground"
                onClick={() => {
                  field.handleChange("");
                  setQuery("");
                  setOpen(false);
                }}
              >
                <span>None (same as review model)</span>
                <X className="size-3.5" />
              </Button>
            ) : null}
            {suggestions.map((item) => (
              <Button
                key={item.id}
                type="button"
                variant="ghost"
                className="h-auto w-full items-start justify-between gap-2 px-2.5 py-2 text-left font-normal"
                onClick={() => {
                  field.handleChange(item.id);
                  setQuery("");
                  setOpen(false);
                }}
              >
                <div className="min-w-0 flex-1 whitespace-normal">
                  <div className="flex items-center gap-1.5 text-sm font-medium">
                    <span className="truncate">{item.label}</span>
                  </div>
                  <div className="truncate font-mono text-[11px] text-muted-foreground">
                    {item.id}
                  </div>
                  <div className="text-[11px] text-muted-foreground">{item.note}</div>
                </div>
                {field.state.value === item.id ? (
                  <Check className="mt-0.5 size-4 shrink-0 text-foreground" />
                ) : null}
              </Button>
            ))}
            {trimmed !== "" && !exactMatch ? (
              <>
                <Separator className="my-1" />
                <Button
                  type="button"
                  variant="ghost"
                  className="h-auto w-full justify-start gap-2 px-2.5 py-2 text-left text-sm font-normal"
                  onClick={() => {
                    field.handleChange(trimmed);
                    setQuery("");
                    setOpen(false);
                  }}
                >
                  <Plus className="size-3.5 shrink-0" />
                  <span className="truncate">
                    Use custom: <code className="font-mono text-xs">{trimmed}</code>
                  </span>
                </Button>
              </>
            ) : null}
          </div>
        </PopoverContent>
      </Popover>
    </FieldShell>
  );
}

/**
 * Variant (effort / thinking / fast mode) picker bound to a `variants` field.
 * Pass it as a model field's `labelAction`; renders nothing when the model
 * has no variant controls.
 */
function ModelVariantField({
  provider,
  model,
  tier,
}: {
  readonly provider: ProviderId;
  readonly model: string;
  readonly tier: ModelTier;
}) {
  const field = useFieldContext<ModelVariants>();
  return (
    <ModelVariantPicker
      provider={provider}
      model={model}
      tier={tier}
      value={field.state.value[tier]}
      onChange={(variant) =>
        field.handleChange({
          ...field.state.value,
          [tier]: variant,
        })
      }
    />
  );
}

function SubmitButton({
  label,
  pendingLabel = "Saving…",
}: {
  readonly label: string;
  readonly pendingLabel?: string;
}) {
  const form = useFormContext();
  return (
    <form.Subscribe selector={(state) => [state.canSubmit, state.isSubmitting] as const}>
      {([canSubmit, isSubmitting]) => (
        <Button type="submit" disabled={!canSubmit || isSubmitting}>
          {isSubmitting ? pendingLabel : label}
        </Button>
      )}
    </form.Subscribe>
  );
}

/** App-wide form hook with shadcn-bound field components (TanStack Form composition). */
export const { useAppForm, withForm } = createFormHook({
  fieldContext,
  formContext,
  fieldComponents: {
    TextField,
    NumberField,
    TextareaField,
    TagListField,
    SwitchField,
    SelectField,
    ModelComboboxField,
    ModelVariantField,
  },
  formComponents: { SubmitButton },
});

/** Pure: "a, b\nc" → ["a", "b", "c"]. */
export const splitList = (value: string): ReadonlyArray<string> =>
  value
    .split(/[\n,]/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
