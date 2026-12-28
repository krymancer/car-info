import { useId, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, KeyRound, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { api, ApiError, getServerUrl, isOffline, type IntegrationToken } from "@/lib/api";
import { copyText } from "@/lib/clipboard";
import { timestampDate } from "@/lib/format";
import { MCP_CLIENTS, mcpSetup, mcpUrl, TOKEN_PLACEHOLDER } from "@/lib/mcp";
import { Field, Section } from "@/components/field";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

type Created = IntegrationToken & { token: string };

const TOKENS = ["integration-tokens"];

const message = (e: unknown) => {
  if (isOffline(e)) return "Can't reach the server";
  // The Android app can be newer than the server it talks to.
  if (e instanceof ApiError && e.status === 404) return "This server doesn't support access tokens yet. Update it first.";
  return (e as Error).message;
};

function CopyButton({ text, label, className }: { text: string; label: string; className?: string }) {
  // Remembers what was copied, so the check mark goes away when the text changes.
  const [copied, setCopied] = useState<string | null>(null);
  const done = copied === text;
  const copy = async () => {
    if (await copyText(text)) {
      setCopied(text);
      toast.success("Copied");
      setTimeout(() => setCopied(null), 2000);
    } else {
      toast.error("Couldn't copy. Select the text and copy it by hand.");
    }
  };
  return (
    <Button type="button" variant="outline" className={className} aria-label={label} onClick={() => void copy()}>
      {done ? <Check /> : <Copy />} Copy
    </Button>
  );
}

/** Read-only value that can be copied with the button, or by hand if the clipboard is blocked. */
function CopyField({ label, value, autoFocus }: { label: string; value: string; autoFocus?: boolean }) {
  const id = useId();
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id} className="text-muted-foreground">{label}</Label>
      <div className="flex gap-2">
        <Input
          id={id}
          readOnly
          autoFocus={autoFocus}
          autoComplete="off"
          spellCheck={false}
          value={value}
          onFocus={(e) => e.target.select()}
          className="h-10 font-mono"
        />
        <CopyButton text={value} label={`Copy ${label}`} className="h-10" />
      </div>
    </div>
  );
}

/** Settings section to connect AI clients: the address, access tokens and setup to paste into each client. */
export function McpAccess({ needsToken }: { needsToken: boolean }) {
  const qc = useQueryClient();
  const [name, setName] = useState("");
  // Kept only here, never in the persisted query cache: once this closes, the token can't be shown again.
  const [created, setCreated] = useState<Created | null>(null);
  const url = mcpUrl(getServerUrl() || location.origin);

  const tokens = useQuery({ queryKey: TOKENS, queryFn: () => api<IntegrationToken[]>("/tokens") });

  // networkMode "always": fail right away when offline instead of creating or revoking something much later.
  const create = useMutation({
    mutationFn: () => api<Created>("/tokens", { method: "POST", body: { name: name.trim() } }),
    networkMode: "always",
    gcTime: 0,
    onSuccess: (t) => {
      setCreated(t);
      setName("");
      void qc.invalidateQueries({ queryKey: TOKENS });
    },
  });
  const revoke = useMutation({
    mutationFn: async (t: IntegrationToken) => {
      try {
        await api(`/tokens/${t.id}`, { method: "DELETE" });
      } catch (e) {
        // Already revoked from another device: same result.
        if (!(e instanceof ApiError && e.status === 404)) throw e;
      }
    },
    networkMode: "always",
    onSuccess: (_, t) => {
      setCreated((c) => (c?.id === t.id ? null : c));
      qc.setQueryData<IntegrationToken[]>(TOKENS, (list) => list?.filter((x) => x.id !== t.id));
      void qc.invalidateQueries({ queryKey: TOKENS });
      toast.success(`Revoked “${t.name}”`);
    },
    onError: (e) => toast.error(message(e)),
  });

  return (
    <Section title="AI access (MCP)">
      <p className="text-sm text-muted-foreground">
        Connect Claude Code, Codex, Cursor and other AI agents to log records, search and read stats.
      </p>
      <CopyField label="MCP URL" value={url} />

      {needsToken ? (
        <p className="text-sm text-muted-foreground">
          <strong className="font-medium text-foreground">A token gives full access to your records:</strong> it can read,
          add, edit and delete every vehicle, record and reminder, and open receipts. It can't sign in to the app, use
          backups or manage tokens. It works until you revoke it.
        </p>
      ) : (
        <p className="text-sm text-muted-foreground">
          <strong className="font-medium text-foreground">This server has no password, so no token is needed.</strong>{" "}
          Anyone who can reach it can read, change and delete everything. To require tokens, set APP_PASSWORD on the server.
        </p>
      )}

      {needsToken && !created && (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim() && !create.isPending) create.mutate();
          }}
        >
          <Field
            label="Token name"
            value={name}
            onChange={setName}
            maxLength={60}
            autoComplete="off"
            placeholder="Claude Code on my laptop"
            hint="Use one per client, so you can revoke them separately."
          />
          {create.isError && <p role="alert" className="text-sm text-destructive">{message(create.error)}</p>}
          <Button type="submit" className="h-9" disabled={!name.trim() || create.isPending}>
            <KeyRound /> {create.isPending ? "Creating…" : "Create token"}
          </Button>
        </form>
      )}

      {created && (
        <div role="group" aria-label="New token" className="space-y-3 rounded-xl border border-primary/40 p-3">
          <p role="status" className="text-sm">
            <strong className="font-medium">“{created.name}” is ready.</strong> Copy the token now: it won't be shown again.
          </p>
          <CopyField label="Token" value={created.token} autoFocus />
          <Button type="button" variant="secondary" onClick={() => setCreated(null)}>Done, hide the token</Button>
        </div>
      )}

      <div className="space-y-2">
        <h3 className="text-sm font-medium">Set up a client</h3>
        <Tabs defaultValue="claude">
          <TabsList className="w-full">
            {MCP_CLIENTS.map((c) => (
              <TabsTrigger key={c.id} value={c.id} className="text-xs sm:text-sm">{c.label}</TabsTrigger>
            ))}
          </TabsList>
          {MCP_CLIENTS.map((c) => {
            const setup = mcpSetup(c.id, url, needsToken ? (created?.token ?? TOKEN_PLACEHOLDER) : null);
            return (
              <TabsContent key={c.id} value={c.id} className="min-w-0 space-y-2">
                <p className="text-xs text-muted-foreground">{c.hint}</p>
                <pre
                  tabIndex={0}
                  aria-label={`${c.label} setup`}
                  className="rounded-lg bg-muted p-3 font-mono text-xs break-all whitespace-pre-wrap outline-none select-text focus-visible:ring-3 focus-visible:ring-ring/50"
                >
                  {setup}
                </pre>
                <CopyButton text={setup} label={`Copy ${c.label} setup`} />
                {needsToken && (
                  <p className="text-xs text-muted-foreground">
                    {created
                      ? "Includes your new token, so paste it only where it's needed."
                      : `Create a token to have it filled in here, or replace ${TOKEN_PLACEHOLDER} with one you saved.`}
                  </p>
                )}
              </TabsContent>
            );
          })}
        </Tabs>
      </div>

      {(needsToken || !!tokens.data?.length) && (
        <div className="space-y-2">
          <h3 className="text-sm font-medium">Active tokens</h3>
          {tokens.isPending && <Skeleton className="h-12 w-full" />}
          {tokens.isError && (
            <div role="alert" className="flex flex-wrap items-center justify-between gap-2 text-sm text-destructive">
              {message(tokens.error)}
              <Button type="button" variant="outline" size="sm" onClick={() => void tokens.refetch()}>Try again</Button>
            </div>
          )}
          {tokens.data?.length === 0 && <p className="text-sm text-muted-foreground">None yet.</p>}
          {!!tokens.data?.length && (
            <ul className="divide-y">
              {tokens.data.map((t) => (
                <li key={t.id} className="flex items-center justify-between gap-3 py-2">
                  <div className="min-w-0">
                    <p className="truncate text-sm" title={t.name}>{t.name}</p>
                    <p className="text-xs text-muted-foreground">
                      Created {timestampDate(t.created_at)} · {t.last_used_at ? `last used ${timestampDate(t.last_used_at)}` : "never used"}
                    </p>
                  </div>
                  <AlertDialog>
                    <AlertDialogTrigger asChild>
                      <Button
                        type="button"
                        variant="destructive"
                        aria-label={`Revoke ${t.name}`}
                        disabled={revoke.isPending && revoke.variables?.id === t.id}
                      >
                        <Trash2 /> Revoke
                      </Button>
                    </AlertDialogTrigger>
                    <AlertDialogContent>
                      <AlertDialogHeader>
                        <AlertDialogTitle>Revoke “{t.name}”?</AlertDialogTitle>
                        <AlertDialogDescription>
                          Whatever uses this token loses access right away. Your records and other tokens aren't affected.
                        </AlertDialogDescription>
                      </AlertDialogHeader>
                      <AlertDialogFooter>
                        <AlertDialogCancel>Cancel</AlertDialogCancel>
                        <AlertDialogAction variant="destructive" onClick={() => revoke.mutate(t)}>Revoke</AlertDialogAction>
                      </AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Section>
  );
}
