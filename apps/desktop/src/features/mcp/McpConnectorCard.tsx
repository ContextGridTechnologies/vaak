import type { Ref } from "react";
import {
  AppWindowIcon,
  BookOpenIcon,
  ChevronRightIcon,
  CircleCheckIcon,
  DramaIcon,
  FileDownIcon,
  FolderOpenIcon,
  GitBranchIcon,
  GlobeIcon,
  ListTreeIcon,
  MonitorCogIcon,
  MonitorIcon,
  NetworkIcon,
  PanelsTopLeftIcon,
  PlugIcon,
  SearchIcon,
  TerminalIcon,
  WrenchIcon,
  type LucideIcon,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { McpConnector } from "@/lib/tauri/mcp";
import { cn } from "@/lib/utils";

const blue = "bg-blue-500/10 text-blue-700 dark:text-blue-300";
const green = "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300";
const violet = "bg-violet-500/10 text-violet-700 dark:text-violet-300";
const orange = "bg-orange-500/10 text-orange-700 dark:text-orange-300";

const previews: Record<string, [LucideIcon, string, string]> = {
  "io.github.shanselman.flaui-mcp": [MonitorCogIcon, blue, "Open Windows apps, read text and interact with on-screen controls."],
  "io.github.CursorTouch/Windows-MCP": [AppWindowIcon, violet, "Control apps, manage files and run PowerShell commands."],
  "io.github.sbroenne/mcp-windows": [PanelsTopLeftIcon, blue, "Find Windows controls and read data from tables."],
  "io.github.microsoft/playwright-mcp": [DramaIcon, green, "Navigate websites and interact with page elements."],
  "io.github.modelcontextprotocol/server-filesystem": [FolderOpenIcon, orange, "Read, edit and search files in folders you approve."],
  "io.github.modelcontextprotocol/server-git": [GitBranchIcon, orange, "Inspect changes and work with Git repositories."],
  "io.github.modelcontextprotocol/server-fetch": [FileDownIcon, blue, "Fetch web pages and convert them to Markdown."],
  "io.github.ChromeDevTools/chrome-devtools-mcp": [GlobeIcon, green, "Inspect pages and fill forms in Chrome or Edge."],
  "io.github.upstash/context7": [BookOpenIcon, green, "Look up documentation for a specific library version."],
  "io.github.modelcontextprotocol/server-memory": [NetworkIcon, violet, "Save facts and their relationships on this device."],
  "io.github.modelcontextprotocol/server-sequential-thinking": [ListTreeIcon, blue, "Break problems into steps and revisit earlier decisions."],
  "io.github.wonderwhy-er/desktop-commander": [TerminalIcon, violet, "Run terminal commands, edit files and use the clipboard."],
  "io.github.nickclyde/duckduckgo-mcp-server": [SearchIcon, orange, "Search the web and read pages with DuckDuckGo."],
};

export function isPreview(connector: McpConnector) {
  return !connector.installed && connector.status !== "available";
}

export function connectorSummary(connector: McpConnector) {
  return previews[connector.connectorId]?.[2] ?? connector.description;
}

export function ConnectorIcon({ connector }: { connector: McpConnector }) {
  const [Icon, color] = previews[connector.connectorId] ?? [PlugIcon, "bg-muted text-muted-foreground"];
  return (
    <span aria-hidden="true" className={cn("flex size-11 shrink-0 items-center justify-center rounded-xl", color)}>
      <Icon className="size-6" strokeWidth={1.8} />
    </span>
  );
}

export function ConnectorMeta({ connector }: { connector: McpConnector }) {
  const count = connector.tools.length;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted-foreground">
      <span className="flex items-center gap-1.5"><MonitorIcon className="size-3.5" />Local</span>
      <span>v{connector.version}</span>
      {count > 0 && (
        <span className="flex items-center gap-1.5">
          <WrenchIcon className="size-3.5" />{count} {count === 1 ? "tool" : "tools"}
        </span>
      )}
    </div>
  );
}

type McpConnectorCardProps = {
  connector: McpConnector;
  actionRef?: Ref<HTMLButtonElement>;
  onSelect: () => void;
};

export function McpConnectorCard({ connector, actionRef, onSelect }: McpConnectorCardProps) {
  const preview = isPreview(connector);
  const Heading = preview ? "h3" : "h2";
  const action = connector.installed ? "Manage" : "View";

  return (
    <Card
      role="listitem"
      className={cn(
        "group relative flex-row items-start gap-3 p-4 ring-border transition-shadow hover:ring-primary/40 focus-within:ring-2 focus-within:ring-ring",
        !preview && "flex-wrap items-center gap-4 p-5",
      )}
    >
      <ConnectorIcon connector={connector} />
      <div className={cn("min-w-0 flex-1", !preview && "basis-56")}>
        <div className="flex flex-wrap items-center gap-2">
          <Heading className="text-base font-semibold tracking-tight [overflow-wrap:anywhere]">{connector.name}</Heading>
          {!preview && (
            <Badge className={connector.installed ? "bg-success/10 text-success" : "bg-primary/10 text-primary"}>
              {connector.installed ? <><CircleCheckIcon />Installed</> : "Available"}
            </Badge>
          )}
        </div>
        <p className="mt-1 leading-5 text-muted-foreground [overflow-wrap:anywhere]">
          {connectorSummary(connector)}
        </p>
        {!preview && <div className="mt-3"><ConnectorMeta connector={connector} /></div>}
      </div>
      <Button
        type="button"
        ref={actionRef}
        onClick={onSelect}
        variant={preview ? "ghost" : "default"}
        size={preview ? "icon-sm" : "sm"}
        className={cn(
          "ml-auto self-center rounded-lg after:absolute after:inset-0 focus-visible:ring-0 active:not-aria-[haspopup]:translate-none",
          preview && "-mr-2 w-6 text-muted-foreground group-hover:text-primary hover:bg-transparent",
        )}
        aria-label={`${action} ${connector.name}`}
      >
        {!preview && action}
        <ChevronRightIcon aria-hidden="true" className="size-4" />
      </Button>
    </Card>
  );
}
