import { CheckIcon } from "lucide-react";

import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Button } from "@/components/ui/button";
import { providerCatalog } from "@/features/providers";
import type { ProviderCatalogItem } from "@/features/providers";
import type { SpeechProviderId } from "@/lib/tauri";
import { cn } from "@/lib/utils";

type ProviderSelectorProps = {
  showKeySetup?: boolean;
  activeProviderId?: SpeechProviderId;
  selectedProviderId: SpeechProviderId;
  onSelectProvider: (providerId: SpeechProviderId) => void;
};

const speechProviderCatalog = providerCatalog.filter(isSpeechProvider);

export function ProviderSelector({
  selectedProviderId,
  showKeySetup = false,
  activeProviderId,
  onSelectProvider,
}: ProviderSelectorProps) {
  return (
    <FieldGroup>
      <Field>
        {showKeySetup ? (
          <FieldDescription>
            {speechProviderCatalog.some(provider => provider.id === activeProviderId)
              ? "Select a provider to edit its settings. Testing a key won’t switch providers."
              : "Use a saved key or add a new one. Your provider bills you directly."}
          </FieldDescription>
        ) : <FieldLabel>Provider</FieldLabel>}
        <div className={cn("grid grid-cols-2 pt-1", showKeySetup ? "gap-2 sm:grid-cols-3" : "gap-1.5 sm:grid-cols-1")}>
          {speechProviderCatalog.map((provider) => (
            <Button
              key={provider.id}
              type="button"
              variant="outline"
              aria-pressed={selectedProviderId === provider.id}
              aria-current={showKeySetup && provider.id === activeProviderId ? "true" : undefined}
              className={cn(
                "min-h-12 justify-center rounded-md px-4 py-2 text-sm font-medium shadow-none",
                showKeySetup ? "min-h-10 px-1 text-[13px]" : "min-h-10 justify-start rounded-lg",
                selectedProviderId === provider.id &&
                  "border-primary bg-primary/10 text-foreground hover:bg-primary/10 dark:border-primary dark:bg-primary/15 dark:hover:bg-primary/20",
              )}
              onClick={() => onSelectProvider(provider.id)}
            >
              {showKeySetup && provider.id === activeProviderId && (
                <CheckIcon aria-hidden className="size-3.5 text-success" />
              )}
              {provider.name}
            </Button>
          ))}
        </div>
      </Field>
    </FieldGroup>
  );
}

function isSpeechProvider(
  provider: ProviderCatalogItem,
): provider is ProviderCatalogItem & { id: SpeechProviderId } {
  return (
    provider.id === "openai" ||
    provider.id === "azure-openai" ||
    provider.id === "assemblyai" ||
    provider.id === "deepgram" ||
    provider.id === "elevenlabs" ||
    provider.id === "smallest"
  );
}
