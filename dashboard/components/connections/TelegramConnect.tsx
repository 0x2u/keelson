"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useState, type FormEvent, type ReactNode } from "react";
import { connectTelegramAction, startTelegramAction, telegramChatsAction } from "@/app/connections-actions";
import { ExternalLink } from "@/components/connections/parts";
import { reportOutcome } from "@/components/connections/report";
import { StepUpAction } from "@/components/kit/actions";
import { Button } from "@/components/ui/button";
import { DialogBody, DialogContent, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { Callout } from "@/components/ui/feedback";
import { CheckboxField, Field, TextField } from "@/components/ui/form";
import { connectionRef, nameIssues, type AssignableServer } from "@/lib/connections-core";
import type { TelegramSetup } from "@/lib/ops/telegram";
import { suggestName, type TelegramChat } from "@/lib/telegram-core";

/** How often, and for how long, the dialog looks for a message to the bot before it waits to be asked again. */
const LOOK_EVERY_MS = 3000;
const LOOK_FOR_MS = 2 * 60_000;
const UNANSWERED = "The request failed before the dashboard answered. Check the connection and try again.";
const KINDS: Record<TelegramChat["kind"], string> = { private: "Private chat", group: "Group", channel: "Channel" };

export interface TelegramConnectProps {
  typeSelect: ReactNode;
  servers: AssignableServer[];
  assignTo?: string[];
  /** To the form where every field is typed by hand. */
  onManual: () => void;
  onClose: () => void;
  onDone?: (ref: string) => void;
}

/**
 * Adds a Telegram bot with only its token: the bot is named back with its link, the chats that write to it are listed, and
 * choosing one sends it a test message and adds the connection.
 */
export function TelegramConnect({ typeSelect, servers, assignTo = [], onManual, onClose, onDone }: TelegramConnectProps) {
  const router = useRouter();
  const base = useId();
  const [token, setToken] = useState("");
  const [setup, setSetup] = useState<TelegramSetup | null>(null);
  const [name, setName] = useState("");
  const [chosen, setChosen] = useState<string[]>(assignTo);
  const [chats, setChats] = useState<TelegramChat[]>([]);
  const [looking, setLooking] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  /** The token step, or the key of the chat being added. */
  const [pending, setPending] = useState<string | null>(null);

  const id = setup?.id;
  useEffect(() => {
    if (id === undefined || !looking) return;
    let open = true;
    let timer: number | undefined;
    const until = Date.now() + LOOK_FOR_MS;
    async function look() {
      const r = await telegramChatsAction({ id }).catch(() => null);
      if (!open) return;
      if (!r?.ok) {
        setFailure(r?.error ?? UNANSWERED);
        setLooking(false);
        // The token is gone with an expired setup: back to pasting it.
        if (r?.code === "not_found") setSetup(null);
        return;
      }
      setChats(r.value.chats);
      if (Date.now() >= until) setLooking(false);
      else timer = window.setTimeout(() => void look(), LOOK_EVERY_MS);
    }
    void look();
    return () => {
      open = false;
      clearTimeout(timer);
    };
  }, [id, looking]);

  async function check(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    event.stopPropagation();
    setPending("token");
    setFailure(null);
    try {
      const r = await startTelegramAction({ token });
      if (!r.ok) return setFailure(r.error);
      setToken("");
      setSetup(r.value);
      setName((n) => n || suggestName(r.value.bot.username));
      setChats([]);
      setLooking(true);
    } catch {
      setFailure(UNANSWERED);
    } finally {
      setPending(null);
    }
  }

  const nameProblem = nameIssues(name.trim())[0]?.message;

  async function connect(chat: TelegramChat) {
    if (!setup || nameProblem) return;
    setPending(chat.key);
    setFailure(null);
    try {
      const r = await connectTelegramAction({ id: setup.id, chat: chat.key, name: name.trim(), servers: chosen });
      if (!r.ok) {
        setFailure(r.error);
        if (r.code === "not_found") setSetup(null);
        return;
      }
      const ref = connectionRef("telegram", name.trim());
      reportOutcome(`Added ${ref}`, r.value);
      onDone?.(ref);
      onClose();
      router.refresh();
    } catch {
      setFailure(UNANSWERED);
    } finally {
      setPending(null);
    }
  }

  const problem = failure !== null && (
    <Callout tone="danger" title="Not added" actions={<StepUpAction error={failure} />}>
      {failure}
    </Callout>
  );
  const manual = (
    <Button type="button" variant="link" size="sm" disabled={pending !== null} onClick={onManual}>
      Advanced: enter the details by hand
    </Button>
  );

  if (!setup) {
    return (
      <DialogContent size="lg">
        <form noValidate onSubmit={(e) => void check(e)} className="flex min-h-0 flex-1 flex-col">
          <DialogHeader title="Add a connection" description="Paste the token of a Telegram bot. Keelson finds the chat by itself and sends it a test message." />
          <DialogBody className="grid gap-5">
            {problem}
            {typeSelect}
            <TextField
              id={`${base}-token`}
              label="Bot token"
              hint="In Telegram, send /newbot to @BotFather and copy the token it gives you."
              type="password"
              autoComplete="new-password"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              mono
              autoFocus
            />
          </DialogBody>
          <DialogFooter className="justify-between">
            {manual}
            <div className="flex gap-2">
              <Button type="button" variant="ghost" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" loading={pending !== null} disabled={token.trim() === ""}>
                Continue
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    );
  }

  const link = `https://t.me/${setup.bot.username}`;
  return (
    <DialogContent size="lg">
      <DialogHeader title={`Connect ${setup.bot.name}`} description="Choose who receives the messages. The chat you choose gets a test message." />
      <DialogBody className="grid gap-5">
        {problem}
        <p className="text-[13px] leading-5 text-muted">
          Open <ExternalLink href={link}>@{setup.bot.username}</ExternalLink> and press <span className="font-medium text-fg">Start</span>. For a group, add the bot to it and send a message there.
        </p>

        <TextField
          id={`${base}-name`}
          label="Name"
          hint={
            <>
              Written <span className="font-mono text-fg">{connectionRef("telegram", name.trim() || "<name>")}</span> in files.
            </>
          }
          error={nameProblem}
          value={name}
          onChange={(e) => setName(e.target.value)}
          autoComplete="off"
          mono
        />

        {servers.length > 0 && (
          <Field id={`${base}-servers`} label="Assign to servers" group optional hint="The connection is written into each server's file and its token is sent to that server, signed.">
            <div className="grid gap-3 sm:grid-cols-2">
              {servers.map((s) => (
                <CheckboxField
                  key={s.id}
                  id={`${base}-server-${s.id}`}
                  label={s.name}
                  checked={chosen.includes(s.id)}
                  onCheckedChange={(on) => setChosen(on === true ? [...chosen, s.id] : chosen.filter((x) => x !== s.id))}
                />
              ))}
            </div>
          </Field>
        )}

        <Field id={`${base}-chats`} label="Chats" group>
          {chats.length > 0 && (
            <ul className="divide-y overflow-hidden rounded-xl bg-sunken/50 shadow-[inset_0_0_0_1px_var(--line)]">
              {chats.map((c) => (
                <li key={c.key} className="flex flex-wrap items-center gap-3 px-4 py-2.5">
                  <span className="min-w-0 flex-1 basis-40">
                    <span className="block truncate text-[13px] font-medium">{c.topic ? `${c.title} · ${c.topic}` : c.title}</span>
                    <span className="block text-xs text-faint">{c.topic ? "Topic" : KINDS[c.kind]}</span>
                  </span>
                  <Button type="button" size="xs" loading={pending === c.key} disabled={pending !== null || nameProblem !== undefined} onClick={() => void connect(c)}>
                    Send a test and add
                  </Button>
                </li>
              ))}
            </ul>
          )}
          <p role="status" className="flex flex-wrap items-center gap-x-2 text-[13px] text-muted">
            {looking ? (
              chats.length === 0 ? "Waiting for a message to the bot…" : "Still looking for others…"
            ) : (
              <>
                {chats.length === 0 ? "No message to the bot yet." : null}
                <Button
                  type="button"
                  variant="link"
                  size="sm"
                  className="h-auto"
                  onClick={() => {
                    setFailure(null);
                    setLooking(true);
                  }}
                >
                  Look again
                </Button>
              </>
            )}
          </p>
        </Field>
      </DialogBody>
      <DialogFooter className="justify-between">
        {manual}
        <div className="flex gap-2">
          <Button
            type="button"
            variant="ghost"
            disabled={pending !== null}
            onClick={() => {
              setSetup(null);
              setLooking(false);
              setFailure(null);
            }}
          >
            Back
          </Button>
          <Button type="button" variant="ghost" disabled={pending !== null} onClick={onClose}>
            Cancel
          </Button>
        </div>
      </DialogFooter>
    </DialogContent>
  );
}
