import { useEffect, useState } from "react";
import {
  ChevronRightIcon,
  CircleAlertIcon,
  LoaderCircleIcon,
  MicIcon,
  PlayIcon,
  ShieldQuestionIcon,
  SquareIcon,
  Volume2Icon,
} from "lucide-react";

import { PageHeader, appScreenContentClassName } from "@/components/app";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useAssemblyAiVoiceAgent } from "@/features/floating/useAssemblyAiVoiceAgent";
import { ConnectorIcon } from "@/features/mcp/McpConnectorCard";
import { useSettingsNavigation } from "@/features/settings/SettingsNavigationContext";
import { getMcpConnectors, type McpConnector } from "@/lib/tauri/mcp";
import { cn } from "@/lib/utils";

const wave = [4, 9, 15, 6, 14, 25, 16, 9, 20, 36, 56, 39, 17, 26, 48, 66, 38, 17, 10, 24, 40, 29, 16, 10];

export function CommandModePanel() {
  const agent = useAssemblyAiVoiceAgent({ windowLabel: "main" });
  const approval = agent.pendingApproval;
  const busy = ["connecting", "thinking", "working", "ending"].includes(agent.state);
  const talking = agent.state === "listening" || agent.state === "speaking";
  const StateIcon = approval ? ShieldQuestionIcon
    : agent.state === "error" ? CircleAlertIcon
    : busy ? LoaderCircleIcon
    : agent.state === "speaking" ? Volume2Icon
    : MicIcon;

  return (
    <main className={cn(appScreenContentClassName, "gap-6")}>
      <PageHeader
        title="Voice Agent"
        description="Ask a question out loud or use a tool you’ve approved."
      />
      <section className="flex flex-col items-center gap-5 rounded-2xl bg-[#FFF3EE] px-5 py-10 text-center dark:bg-[#30221F]">
        <div aria-hidden="true" className="flex w-full max-w-lg items-center justify-center gap-5 text-primary">
          {["left", "right"].map((side) => (
            <div
              key={side}
              className={cn(
                "flex h-20 min-w-0 flex-1 items-center justify-between [mask-image:linear-gradient(to_right,transparent,black_80%)]",
                side === "right" && "order-last -scale-x-100",
                talking && "voice-wave-active",
              )}
            >
              {wave.map((height, index) => (
                <span
                  key={index}
                  className="voice-wave-bar w-1 max-w-[2%]"
                  style={{ height, animationDelay: `${index * -0.17}s` }}
                />
              ))}
            </div>
          ))}
          <div className="flex size-20 shrink-0 items-center justify-center rounded-full bg-card ring-8 ring-primary/10">
            <StateIcon className={cn("size-9", busy && "motion-safe:animate-spin")} strokeWidth={1.7} />
          </div>
        </div>
        <p
          role="status"
          className={cn(
            "max-w-lg text-xl font-semibold tracking-tight [overflow-wrap:anywhere]",
            agent.state === "error" && "text-base text-destructive",
          )}
        >
          {agent.message}
        </p>
        <Button
          type="button"
          size="lg"
          className="rounded-full px-6"
          aria-pressed={agent.isActive}
          disabled={agent.state === "ending"}
          onClick={() => void (agent.isActive ? agent.stop() : agent.start())}
        >
          {agent.isActive ? <SquareIcon className="size-3.5 fill-current" /> : <PlayIcon className="size-4 fill-current" />}
          {agent.isActive ? "Stop voice agent" : "Start voice agent"}
        </Button>
      </section>

      {approval ? (
        <Alert className="gap-3 rounded-xl border-primary/30 p-5">
          <AlertTitle className="text-base font-semibold [overflow-wrap:anywhere]">
            {approval.toolName} needs approval
          </AlertTitle>
          <AlertDescription>
            {approval.risk === "read" ? "This action reads information from Windows."
              : approval.risk === "destructive" ? "This action may remove data."
              : "This action can make changes in Windows."} Approval applies only to this request.
          </AlertDescription>
          <code className="max-h-36 overflow-auto rounded-lg bg-muted/50 p-3 text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">
            {JSON.stringify(approval.arguments)}
          </code>
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" size="sm" variant="outline" onClick={() => void agent.respondToApproval(false)}>
              Deny
            </Button>
            <Button type="button" size="sm" onClick={() => void agent.respondToApproval(true)}>
              Approve once
            </Button>
          </div>
        </Alert>
      ) : (
        <AgentConnectors active={agent.isActive} />
      )}
    </main>
  );
}

function AgentConnectors({ active }: { active: boolean }) {
  const { openMcpCatalog } = useSettingsNavigation();
  const [installed, setInstalled] = useState<McpConnector[] | null>();

  useEffect(() => {
    void getMcpConnectors().then(
      (items) => setInstalled(items.filter((item) => item.installed)),
      () => setInstalled(null),
    );
  }, []);

  return (
    <section aria-labelledby="agent-connectors">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
        <h2 id="agent-connectors" className="text-lg font-semibold tracking-tight">MCP connectors</h2>
        {openMcpCatalog && !active && (
          <Button variant="outline" size="sm" className="rounded-lg shadow-none" onClick={openMcpCatalog}>
            Manage MCPs <ChevronRightIcon data-icon="inline-end" />
          </Button>
        )}
      </div>
      {installed?.length ? installed.map((connector) => (
        <div key={connector.connectorId} className="flex items-center gap-3 border-b py-4">
          <ConnectorIcon connector={connector} />
          <div>
            <h3 className="text-sm font-semibold">{connector.name}</h3>
            <p className="mt-1 text-sm text-muted-foreground">{accessSummary(connector)}</p>
          </div>
        </div>
      )) : (
        <p className="py-4 text-sm text-muted-foreground">
          {installed === undefined ? "Loading connectors…"
            : installed === null ? "Couldn’t load your connectors."
            : "No connectors installed. You can still ask questions by voice."}
        </p>
      )}
    </section>
  );
}

function accessSummary(connector: McpConnector) {
  if (!connector.enabled) return "Disabled. Enable this connector in MCPs to use its tools.";
  if (!connector.bound) return "Enabled. Attach this connector to Voice Agent to use its tools.";
  const allowed = connector.tools.filter((tool) => tool.grant === "always").length;
  const ask = connector.tools.filter((tool) => tool.grant === "ask").length;
  if (!allowed && !ask) return "Attached. Choose which tools Voice Agent can use in MCPs.";
  return [
    allowed && `${allowed} ${allowed === 1 ? "tool" : "tools"} always allowed`,
    ask && `${ask} ${ask === 1 ? "tool needs" : "tools need"} approval`,
  ].filter(Boolean).join(", ");
}
