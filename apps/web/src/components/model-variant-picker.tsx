import {
  hasModelControls,
  type ModelCapabilities,
  modelCapabilities,
  type ModelVariant,
  type ModelVariants,
  type ProviderId,
  type ReasoningEffort,
  supportedVariant,
  variantLabel,
} from "@cucabot/contract";
import { Badge } from "@cucabot/ui/components/badge";
import { Button } from "@cucabot/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@cucabot/ui/components/dropdown-menu";
import { ChevronDown, Gauge } from "lucide-react";
import { Fragment, type ReactNode } from "react";

export type ModelTier = "review" | "fast";

/** Pure: drops a key from a variant, keeping the rest. */
const without = (variant: ModelVariant, key: keyof ModelVariant): ModelVariant => {
  const { [key]: _removed, ...rest } = variant;
  return rest;
};

/**
 * Pure: applies an effort pick. Picking the provider default clears the field,
 * so the request leaves it to the provider (T3 Code marks it "Default").
 */
const withEffort = (
  capabilities: ModelCapabilities,
  variant: ModelVariant,
  effort: ReasoningEffort,
): ModelVariant =>
  effort === capabilities.effort?.defaultEffort
    ? without(variant, "effort")
    : { ...variant, effort };

const withToggle = (
  variant: ModelVariant,
  key: "fastMode" | "thinking",
  enabled: boolean,
): ModelVariant => (enabled ? { ...variant, [key]: true } : without(variant, key));

/**
 * Pure: the variants to save for a credential, keeping only what each tier's
 * model supports. The fast tier falls back to the review model when unset.
 */
export const variantsToSave = (
  provider: ProviderId,
  reviewModel: string,
  fastModel: string,
  variants: ModelVariants,
): ModelVariants => {
  const review = supportedVariant(modelCapabilities(provider, reviewModel), variants.review);
  const fast = supportedVariant(
    modelCapabilities(provider, fastModel === "" ? reviewModel : fastModel),
    variants.fast,
  );
  return {
    ...(Object.keys(review).length === 0 ? {} : { review }),
    ...(Object.keys(fast).length === 0 ? {} : { fast }),
  };
};

/** Read-only summary of a tier's variant, e.g. `High · Fast`, or null when the model has no controls. */
export function ModelVariantSummary({
  provider,
  model,
  variant,
}: {
  readonly provider: ProviderId;
  readonly model: string;
  readonly variant: ModelVariant | undefined;
}) {
  const capabilities = modelCapabilities(provider, model);
  if (!hasModelControls(capabilities)) {
    return null;
  }
  return (
    <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
      <Gauge className="size-3" aria-hidden />
      {variantLabel(capabilities, variant)}
    </span>
  );
}

function ToggleSection({
  label,
  description,
  value,
  onChange,
}: {
  readonly label: string;
  readonly description: string;
  readonly value: boolean;
  readonly onChange: (enabled: boolean) => void;
}) {
  return (
    <DropdownMenuGroup>
      <DropdownMenuLabel>{label}</DropdownMenuLabel>
      <p className="px-1.5 pb-1 text-xs text-pretty text-muted-foreground/80">{description}</p>
      <DropdownMenuRadioGroup
        value={value ? "on" : "off"}
        onValueChange={(next) => onChange(next === "on")}
      >
        <DropdownMenuRadioItem value="on">On</DropdownMenuRadioItem>
        <DropdownMenuRadioItem value="off">
          <span className="flex items-center gap-1.5">
            Off
            <Badge variant="outline" className="h-4 px-1.5 text-[10px] font-normal">
              Default
            </Badge>
          </span>
        </DropdownMenuRadioItem>
      </DropdownMenuRadioGroup>
    </DropdownMenuGroup>
  );
}

/**
 * Model "traits" menu modelled on T3 Code's TraitsPicker: a compact trigger
 * showing the current variant (`High · Fast`) that opens an Effort list plus
 * Thinking / Fast mode toggles. Renders nothing for models without controls.
 */
export function ModelVariantPicker({
  provider,
  model,
  tier,
  value,
  onChange,
}: {
  readonly provider: ProviderId;
  readonly model: string;
  readonly tier: ModelTier;
  readonly value: ModelVariant | undefined;
  readonly onChange: (variant: ModelVariant) => void;
}) {
  const capabilities = modelCapabilities(provider, model);
  if (!hasModelControls(capabilities)) {
    return null;
  }
  const variant = supportedVariant(capabilities, value);
  const label = variantLabel(capabilities, variant);
  const tierName = tier === "review" ? "Review model" : "Fast model";
  const sections: Array<{ readonly key: string; readonly node: ReactNode }> = [];

  if (capabilities.effort !== null) {
    const effort = capabilities.effort;
    sections.push({
      key: "effort",
      node: (
        <DropdownMenuGroup>
          <DropdownMenuLabel>Effort</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={variant.effort ?? effort.defaultEffort}
            onValueChange={(next) => {
              const picked = effort.options.find((option) => option.id === next);
              if (picked !== undefined) {
                onChange(withEffort(capabilities, variant, picked.id));
              }
            }}
          >
            {effort.options.map((option) => (
              <DropdownMenuRadioItem key={option.id} value={option.id} className="items-start">
                <span className="flex min-w-0 flex-col">
                  <span className="flex items-center gap-1.5">
                    {option.label}
                    {option.id === effort.defaultEffort ? (
                      <Badge variant="outline" className="h-4 px-1.5 text-[10px] font-normal">
                        Default
                      </Badge>
                    ) : null}
                  </span>
                  <span className="text-xs text-pretty text-muted-foreground/80">
                    {option.description}
                  </span>
                </span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
      ),
    });
  }
  if (capabilities.thinking) {
    sections.push({
      key: "thinking",
      node: (
        <ToggleSection
          label="Thinking"
          description="Extended thinking before answering. Slower, more thorough."
          value={variant.thinking === true}
          onChange={(enabled) => onChange(withToggle(variant, "thinking", enabled))}
        />
      ),
    });
  }
  if (capabilities.fastMode) {
    sections.push({
      key: "fast",
      node: (
        <ToggleSection
          label="Fast mode"
          description="Faster output at a higher price per token."
          value={variant.fastMode === true}
          onChange={(enabled) => onChange(withToggle(variant, "fastMode", enabled))}
        />
      ),
    });
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="-my-1 max-w-40 text-muted-foreground"
          aria-label={`${tierName} options: ${label}`}
        >
          <Gauge aria-hidden />
          <span className="truncate">{label}</span>
          <ChevronDown aria-hidden className="opacity-60" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        {sections.map((section, index) => (
          <Fragment key={section.key}>
            {index === 0 ? null : <DropdownMenuSeparator />}
            {section.node}
          </Fragment>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
