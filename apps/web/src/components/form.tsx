import { Button } from "@cucabot/ui/components/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@cucabot/ui/components/field";
import { Input } from "@cucabot/ui/components/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@cucabot/ui/components/select";
import { Switch } from "@cucabot/ui/components/switch";
import { Textarea } from "@cucabot/ui/components/textarea";
import { createFormHook, createFormHookContexts } from "@tanstack/react-form";
import { Predicate } from "effect";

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
}

function FieldShell({
  label,
  description,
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
          <FieldLabel htmlFor={field.name}>{label}</FieldLabel>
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
  fieldComponents: { TextField, TextareaField, SwitchField, SelectField },
  formComponents: { SubmitButton },
});

/** Pure: "a, b\nc" → ["a", "b", "c"]. */
export const splitList = (value: string): ReadonlyArray<string> =>
  value
    .split(/[\n,]/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
