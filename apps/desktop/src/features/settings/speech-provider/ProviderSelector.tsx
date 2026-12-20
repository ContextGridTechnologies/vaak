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
  selectedProviderId: SpeechProviderId;
  onSelectProvider: (providerId: SpeechProviderId) => void;
};

const speechProviderCatalog = providerCatalog.filter(isSpeechProvider);

export function ProviderSelector({
  selectedProviderId,
  showKeySetup = false,
  onSelectProvider,
}: ProviderSelectorProps) {
  return (
    <FieldGroup>
      <Field>
        <FieldLabel>{showKeySetup ? "Use your own API key" : "Provider"}</FieldLabel>
        {showKeySetup && (
          <FieldDescription>
            Choose a service to configure. Saving its settings switches dictation to that provider.
          </FieldDescription>
        )}
        <div className={cn("grid grid-cols-2 pt-1", showKeySetup ? "gap-2 sm:grid-cols-3" : "gap-1.5 sm:grid-cols-1")}>
          {speechProviderCatalog.map((provider) => (
            <Button
              key={provider.id}
              type="button"
              variant="outline"
              aria-pressed={selectedProviderId === provider.id}
              className={cn(
                "min-h-12 justify-center rounded-md px-4 py-2 text-sm font-medium shadow-none",
                !showKeySetup && "min-h-10 justify-start rounded-lg",
                selectedProviderId === provider.id &&
                  "border-primary bg-primary/10 text-foreground hover:bg-primary/10 dark:border-primary dark:bg-primary/15 dark:hover:bg-primary/20",
              )}
              onClick={() => onSelectProvider(provider.id)}
            >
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
