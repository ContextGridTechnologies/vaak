import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowLeftIcon,
  CheckCircle2Icon,
  CircleAlertIcon,
  Clock3Icon,
  EyeIcon,
  LockKeyholeIcon,
  PencilLineIcon,
  PlugIcon,
  SearchIcon,
  UnplugIcon,
} from "lucide-react";

import { PageHeader, PermissionCallout, appScreenContentClassName } from "@/components/app";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import {
  getMcpConnectors,
  getMcpSkills,
  installMcpConnector,
  setMcpAgentBinding,
  setMcpConnectorEnabled,
  setMcpSkillBinding,
  setMcpToolGrant,
  testMcpConnector,
  uninstallMcpConnector,
  type McpConnector,
  type McpSkill,
  type McpToolGrant,
} from "@/lib/tauri/mcp";
import { cn } from "@/lib/utils";

import { ConnectorIcon, ConnectorMeta, McpConnectorCard, connectorSummary, isPreview } from "./McpConnectorCard";

const toolLabels: Record<string, string> = {
  windows_launch: "Open an app",
  windows_snapshot: "Inspect window controls",
  windows_click: "Click a control",
  windows_type: "Type text",
  windows_send_keys: "Send keystrokes",
  windows_fill: "Replace text in a field",
  windows_get_text: "Read text",
  windows_screenshot: "Take a screenshot",
  windows_list_windows: "List open windows",
  windows_focus: "Focus a window",
  windows_close: "Close a window",
  windows_batch: "Run multiple actions",
};

export function McpPanel() {
  const [connectors, setConnectors] = useState<McpConnector[]>([]);
  const [skills, setSkills] = useState<McpSkill[]>([]);
  const [loading, setLoading] = useState(true);
  const [catalogLoaded, setCatalogLoaded] = useState(false);
  const [search, setSearch] = useState("");
  const [selectedConnectorId, setSelectedConnectorId] = useState<string | null>(null);
  const [lastViewedId, setLastViewedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [health, setHealth] = useState<string | null>(null);
  const [confirmingRemoval, setConfirmingRemoval] = useState(false);
  const detailHeadingRef = useRef<HTMLHeadingElement>(null);
  const catalogActionRef = useRef<HTMLButtonElement>(null);

  const load = useCallback(async () => {
    try {
      const [nextConnectors, nextSkills] = await Promise.all([
        getMcpConnectors(),
        getMcpSkills(),
      ]);
      setConnectors(nextConnectors);
      setSkills(nextSkills);
      setCatalogLoaded(true);
      setError(null);
    } catch (nextError) {
      setError(errorMessage(nextError));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (selectedConnectorId) {
      detailHeadingRef.current?.focus();
    } else {
      catalogActionRef.current?.focus();
    }
  }, [selectedConnectorId]);

  async function run(action: () => Promise<unknown>) {
    try {
      setError(null);
      await action();
      await load();
    } catch (nextError) {
      setHealth(null);
      setError(errorMessage(nextError));
    }
  }

  const connector = connectors.find(({ connectorId }) => connectorId === selectedConnectorId);

  function renderCard(item: McpConnector) {
    return (
      <McpConnectorCard
        key={item.connectorId}
        connector={item}
        actionRef={item.connectorId === lastViewedId ? catalogActionRef : undefined}
        onSelect={() => {
          setError(null);
          setHealth(null);
          setSelectedConnectorId(item.connectorId);
        }}
      />
    );
  }

  const alert = error && (
    <Alert variant="destructive">
      <CircleAlertIcon />
      <AlertTitle>MCP action failed</AlertTitle>
      <AlertDescription className="[overflow-wrap:anywhere]">{error}</AlertDescription>
    </Alert>
  );

  if (!connector) {
    const query = search.trim().toLowerCase();
    const results = connectors.filter((item) =>
      [item.name, connectorSummary(item), item.description].some((text) => text.toLowerCase().includes(query)),
    );
    const available = results.filter((item) => !isPreview(item));
    const review = results.filter(isPreview);

    return (
      <main className={cn(appScreenContentClassName, "gap-6")}>
        <PageHeader
          title="MCP catalog"
          description="Choose which local tools Voice Agent can use."
          className="sm:items-center"
          actions={connectors.length > 0 && (
            <div className="relative sm:w-60">
              <SearchIcon aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                type="search"
                aria-label="Search connectors"
                placeholder="Search connectors"
                className="h-10 bg-muted/25 pl-9 text-sm"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            </div>
          )}
        />
        {alert}
        {loading ? (
          <p role="status" className="text-sm text-muted-foreground">Loading MCP catalog…</p>
        ) : !catalogLoaded ? (
          <Button variant="outline" className="self-start" onClick={() => void load()}>Try again</Button>
        ) : results.length === 0 ? (
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                {query ? <SearchIcon aria-hidden="true" /> : <UnplugIcon aria-hidden="true" />}
              </EmptyMedia>
              <EmptyTitle>{query ? "No matching connectors" : "No MCPs are available for this device."}</EmptyTitle>
              {query ? (
                <Button type="button" variant="link" onClick={() => setSearch("")}>Clear search</Button>
              ) : (
                <EmptyDescription>Only compatible local connectors appear here.</EmptyDescription>
              )}
            </EmptyHeader>
          </Empty>
        ) : (
          <>
            {available.length > 0 && (
              <div role="list" aria-label="Installed and available connectors" className="grid gap-3">
                {available.map(renderCard)}
              </div>
            )}
            {review.length > 0 && (
              <section aria-labelledby="mcp-under-review">
                <div className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-1">
                  <h2 id="mcp-under-review" className="text-lg font-semibold tracking-tight">Under review</h2>
                  <span className="text-sm text-muted-foreground">{review.length}</span>
                  <span className="ml-auto text-xs text-muted-foreground">Preview only</span>
                </div>
                <div role="list" aria-labelledby="mcp-under-review" className="grid gap-3 sm:grid-cols-2">
                  {review.map(renderCard)}
                </div>
              </section>
            )}
          </>
        )}
      </main>
    );
  }

  return (
    <main className={cn(appScreenContentClassName, "gap-5")}>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        className="-my-2 -ml-2 self-start text-muted-foreground"
        onClick={() => {
          setError(null);
          setHealth(null);
          setConfirmingRemoval(false);
          setLastViewedId(connector.connectorId);
          setSelectedConnectorId(null);
        }}
      >
        <ArrowLeftIcon data-icon="inline-start" />
        Back to MCP catalog
      </Button>
      <header className="flex items-center gap-4">
        <ConnectorIcon connector={connector} />
        <div className="min-w-0">
          <h1
            tabIndex={-1}
            ref={detailHeadingRef}
            className="mb-1 scroll-mt-20 rounded text-2xl font-semibold tracking-tight [overflow-wrap:anywhere] focus-visible:ring-2 focus-visible:ring-ring"
          >
            {connector.name}
          </h1>
          <ConnectorMeta connector={connector} />
        </div>
      </header>
      {alert}
      {isPreview(connector) ? (
        <section className="space-y-5">
          <p className="max-w-2xl text-sm leading-6 text-muted-foreground">{connector.description}</p>
          <div className="flex items-start gap-3 rounded-xl bg-sidebar p-5">
            <Clock3Icon aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
            <div>
              <h2 className="text-base font-semibold">Under review</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                You can’t install this connector or give it access to Voice Agent while Vaak reviews it.
              </p>
            </div>
          </div>
        </section>
      ) : (
        <>
          <section aria-labelledby="mcp-connection" className="rounded-xl border">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
              <h2 id="mcp-connection" className="text-base font-semibold">
                Connection
              </h2>
              <div className="flex flex-wrap items-center gap-2">
                {connector.installed ? (
                  <>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={health === "Testing…" || confirmingRemoval}
                      onClick={() => {
                        setHealth("Testing…");
                        void run(async () => {
                          const result = await testMcpConnector();
                          setHealth(result.ready
                            ? `Ready · ${result.discoveredTools.length} tools discovered`
                            : "Not ready");
                        });
                      }}
                    >
                      <PlugIcon data-icon="inline-start" />
                      Test connection
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                      disabled={health === "Testing…"}
                      aria-expanded={confirmingRemoval}
                      onClick={() => setConfirmingRemoval(!confirmingRemoval)}
                    >
                      Uninstall
                    </Button>
                  </>
                ) : (
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => void run(() => installMcpConnector(connector.connectorId))}
                  >
                    Install
                  </Button>
                )}
              </div>
            </div>
            {confirmingRemoval && (
              <PermissionCallout
                className="m-3 w-auto p-4 [&>div:last-child]:col-span-full [&>div:last-child]:justify-end"
                tone="warning"
                title={`Uninstall ${connector.name}?`}
                action={
                  <>
                    <Button size="sm" variant="outline" onClick={() => setConfirmingRemoval(false)}>Cancel</Button>
                    <Button
                      size="sm"
                      variant="destructive"
                      onClick={() => {
                        setConfirmingRemoval(false);
                        setHealth(null);
                        void run(() => uninstallMcpConnector(connector.connectorId));
                      }}
                    >
                      Confirm uninstall
                    </Button>
                  </>
                }
              >
                This detaches the connector from Voice Agent and clears its saved tool permissions.
              </PermissionCallout>
            )}
            {health && (
              <p role="status" className="flex items-center gap-2 border-b px-4 py-2 text-sm text-muted-foreground">
                {health.startsWith("Ready") && <CheckCircle2Icon aria-hidden="true" className="size-4 text-success" />}
                {health}
              </p>
            )}
            <div className="grid divide-y sm:grid-cols-2 sm:divide-x sm:divide-y-0">
              <ControlRow
                label={`Enable ${connector.name}`}
                visibleLabel="Enable connector"
                description="Let Vaak start this connector when needed."
                checked={connector.enabled}
                disabled={!connector.installed}
                onCheckedChange={(enabled) =>
                  void run(() => setMcpConnectorEnabled(connector.connectorId, enabled))
                }
              />
              <ControlRow
                label="Attach to Voice Agent"
                description="Use granted tools in new voice sessions."
                checked={connector.bound}
                disabled={!connector.installed}
                onCheckedChange={(enabled) =>
                  void run(() => setMcpAgentBinding(connector.connectorId, enabled))
                }
              />
            </div>
          </section>

          <section aria-labelledby="mcp-permissions">
            <h2 id="mcp-permissions" className="text-lg font-semibold tracking-tight">Tool permissions</h2>
            <p className="mt-1 mb-3 text-sm text-muted-foreground">
              {connector.installed
                ? "Choose “Ask every time” to review each action before it runs."
                : "Install this connector to set permissions. Installing it grants no tools."}
            </p>
            <div className="divide-y rounded-xl border">
              {connector.tools.map((tool) => {
                const blocked = tool.name === "windows_batch" || tool.name === "windows_close";
                const RiskIcon = blocked ? LockKeyholeIcon : tool.risk === "read" ? EyeIcon : PencilLineIcon;
                const label = toolLabels[tool.name];

                return (
                  <div
                    key={tool.name}
                    className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-1 px-4 py-2.5 sm:grid-cols-[minmax(0,1fr)_11rem_10rem]"
                  >
                    <div className="min-w-0 [overflow-wrap:anywhere]">
                      {label && <span className="block text-sm font-medium">{label}</span>}
                      <code className="block text-xs leading-5 text-muted-foreground">{tool.name}</code>
                    </div>
                    <span className="flex items-center gap-1.5 text-xs text-muted-foreground max-sm:col-start-1">
                      <RiskIcon aria-hidden="true" className="size-3.5 shrink-0" />
                      {blocked ? "Blocked by Vaak policy" : tool.risk === "read" ? "Read only" : tool.risk === "destructive" ? "Destructive" : "Can make changes"}
                    </span>
                    <select
                      aria-label={`Permission for ${tool.name}`}
                      className="h-9 cursor-pointer rounded-lg border border-input bg-background px-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:bg-muted/40 disabled:text-muted-foreground max-sm:col-start-2 max-sm:row-span-2 max-sm:row-start-1"
                      value={tool.grant}
                      disabled={!connector.installed || blocked}
                      onChange={(event) => {
                        const grant = event.target.value as McpToolGrant;
                        if (grant === "notGranted") return;
                        void run(() => setMcpToolGrant(connector.connectorId, tool.name, grant));
                      }}
                    >
                      <option value="notGranted" disabled>Not granted</option>
                      <option value="always">Always allow</option>
                      <option value="ask">Ask every time</option>
                      <option value="deny">Deny</option>
                    </select>
                  </div>
                );
              })}
            </div>
          </section>

          {skills.length > 0 && (
            <section aria-labelledby="mcp-skills">
              <h2 id="mcp-skills" className="text-lg font-semibold tracking-tight">Skills</h2>
              <p className="mt-1 mb-3 text-sm text-muted-foreground">
                Skills give Voice Agent instructions without granting tool access.
              </p>
              <div className="divide-y rounded-xl border">
                {skills.map((skill) => (
                  <ControlRow
                    key={skill.skillId}
                    label={`Attach ${skill.name}`}
                    visibleLabel={skill.name}
                    description="Use these instructions in new voice sessions."
                    checked={skill.bound}
                    disabled={!skill.enabled}
                    onCheckedChange={(enabled) =>
                      void run(() => setMcpSkillBinding(skill.skillId, enabled))
                    }
                  />
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </main>
  );
}

function ControlRow({
  label,
  visibleLabel = label,
  description,
  checked,
  disabled,
  onCheckedChange,
}: {
  label: string;
  visibleLabel?: string;
  description: string;
  checked: boolean;
  disabled?: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex items-center justify-between gap-4 p-4">
      <span>
        <span className="block text-sm font-medium">{visibleLabel}</span>
        <span className="mt-1 block text-xs leading-4 text-muted-foreground">{description}</span>
      </span>
      <Switch
        aria-label={label}
        checked={checked}
        disabled={disabled}
        onCheckedChange={onCheckedChange}
      />
    </label>
  );
}

function errorMessage(error: unknown): string {
  if (typeof error === "object" && error && "message" in error) {
    return String(error.message);
  }
  return String(error);
}
