// PROTOTYPE — throwaway spike for "Does Knock hold up against Cadence?" (issue #17).
// Not production code. Lives only on the prototype/knock-spike branch.
//
// Four checks, all on one page at /prototype/knock:
//   1. Signed user tokens follow the DevUI switcher
//   2. Node SDK triggers a Discussion Reply Notification into the feed
//   3. Headless feed API: list / unread count / mark seen + read (raw fetch, no Knock UI kit)
//   4. Preferences: new Enrollment → Instructor is off by default, opt-in
import { useCallback, useEffect, useState } from "react";
import { data, Form, useActionData } from "react-router";
import { envLoadedByDevServer, knock, signUserToken } from "~/lib/prototype-knock.server";
import { eq } from "drizzle-orm";
import type { Route } from "./+types/prototype.knock";
import { db } from "~/db";
import { users } from "~/db/schema";
import { getCurrentUserId } from "~/lib/session";

const REPLY_WORKFLOW = "discussion-reply";
const ENROLLMENT_WORKFLOW = "new-enrollment";
const ENROLLMENT_CATEGORY = "new-enrollment";

function allUsers() {
  return db
    .select({ id: users.id, name: users.name, email: users.email, role: users.role })
    .from(users)
    .all();
}

export async function loader({ request }: Route.LoaderArgs) {
  const currentUserId = await getCurrentUserId(request);
  const everyone = allUsers();
  const me = everyone.find((u) => u.id === currentUserId);
  // No throw here: a thrown 401 replaces the whole layout, DevUI switcher included.
  if (!me) return null;

  const knockUserId = String(me.id);
  const userToken = await signUserToken(knockUserId, { expiresInSeconds: 3600 });
  let preferences: unknown;
  try {
    preferences = await knock.users.getPreferences(knockUserId, "default");
  } catch (e) {
    preferences = { error: String(e) };
  }

  return {
    me,
    everyone,
    knockUserId,
    userToken,
    publicApiKey: process.env.KNOCK_PUBLIC_API_KEY!,
    feedChannelId: process.env.KNOCK_FEED_CHANNEL_ID!,
    envLoadedByDevServer,
    preferences,
  };
}

export async function action({ request }: Route.ActionArgs) {
  const currentUserId = await getCurrentUserId(request);
  if (!currentUserId) throw data("Select a user from the DevUI panel", { status: 401 });
  const everyone = allUsers();
  const me = everyone.find((u) => u.id === currentUserId)!;
  const form = await request.formData();
  const intent = String(form.get("intent"));
  const inline = (u: (typeof everyone)[number]) => ({
    id: String(u.id),
    name: u.name,
    email: u.email,
  });

  try {
    if (intent === "trigger-reply" || intent === "trigger-enrollment") {
      const recipient = everyone.find((u) => u.id === Number(form.get("recipientId")))!;
      const isReply = intent === "trigger-reply";
      const result = await knock.workflows.trigger(
        isReply ? REPLY_WORKFLOW : ENROLLMENT_WORKFLOW,
        {
          recipients: [inline(recipient)],
          actor: inline(me),
          data: isReply
            ? { lessonTitle: "Prototype lesson", excerpt: `Reply at ${new Date().toLocaleTimeString()}` }
            : { courseTitle: "Prototype course" },
        }
      );
      return { intent, ok: true, recipient: recipient.name, result };
    }
    if (intent === "opt-in" || intent === "opt-out") {
      const result = await knock.users.setPreferences(String(me.id), "default", {
        __persistence_strategy__: "merge",
        categories: {
          [ENROLLMENT_CATEGORY]: { channel_types: { in_app_feed: intent === "opt-in" } },
        },
      });
      return { intent, ok: true, result };
    }
    if (intent === "clear-prefs") {
      await knock.users.unsetPreferences(String(me.id), "default");
      return { intent, ok: true, result: "user preference set removed (back to environment default)" };
    }
    return { intent, ok: false, result: "unknown intent" };
  } catch (e) {
    return { intent, ok: false, result: e instanceof Error ? e.message : String(e) };
  }
}

type FeedItem = {
  id: string;
  inserted_at: string;
  read_at: string | null;
  seen_at: string | null;
  source: { key: string; categories: string[] };
  blocks: { name: string; rendered: string }[];
};
type FeedResponse = {
  entries: FeedItem[];
  meta: { total_count: number; unread_count: number; unseen_count: number };
};

export default function PrototypeKnock({ loaderData }: Route.ComponentProps) {
  if (!loaderData) {
    return (
      <div className="m-6 rounded border border-dashed border-amber-500 p-4 text-sm">
        <strong>PROTOTYPE</strong> — no user selected. Pick one with “Switch user” in the DevUI panel
        (bottom right).
      </div>
    );
  }
  return <Spike loaderData={loaderData} />;
}

function Spike({ loaderData }: { loaderData: NonNullable<Route.ComponentProps["loaderData"]> }) {
  const { me, everyone, knockUserId, userToken, publicApiKey, feedChannelId } = loaderData;
  const actionData = useActionData<typeof action>();
  const [feed, setFeed] = useState<FeedResponse | null>(null);
  const [log, setLog] = useState<string[]>([]);

  // Raw calls to Knock's client API: public key + signed user token. No Knock SDK in the browser.
  const knockFetch = useCallback(
    async (label: string, path: string, init?: RequestInit, token = userToken) => {
      const res = await fetch(`https://api.knock.app${path}`, {
        ...init,
        headers: {
          Authorization: `Bearer ${publicApiKey}`,
          "X-Knock-User-Token": token,
          "Content-Type": "application/json",
        },
      });
      const text = await res.text();
      setLog((l) => [`${label} → HTTP ${res.status} ${res.ok ? "" : text.slice(0, 200)}`, ...l].slice(0, 12));
      return { res, json: text ? JSON.parse(text) : null };
    },
    [publicApiKey, userToken]
  );

  const loadFeed = useCallback(async () => {
    const { res, json } = await knockFetch(
      "list feed",
      `/v1/users/${knockUserId}/feeds/${feedChannelId}?page_size=20`
    );
    setFeed(res.ok ? json : null);
  }, [knockFetch, knockUserId, feedChannelId]);

  useEffect(() => {
    void loadFeed();
  }, [loadFeed, actionData]);

  const mark = async (label: string, path: string, method: string, body?: unknown) => {
    await knockFetch(label, path, { method, body: body ? JSON.stringify(body) : undefined });
    await loadFeed();
  };
  const ids = feed?.entries.map((e) => e.id) ?? [];
  const someoneElse = everyone.find((u) => u.id !== me.id)!;

  return (
    <div className="mx-auto max-w-4xl space-y-6 p-6 text-sm">
      <div className="rounded border border-dashed border-amber-500 bg-amber-50 p-3 dark:bg-amber-950/30">
        <strong>PROTOTYPE</strong> — Knock spike for issue #17. Throwaway. Viewing as{" "}
        <strong>
          {me.name} ({me.role}, Knock user id “{knockUserId}”)
        </strong>
        . Switch users in the DevUI panel and this page follows.
        <div className="mt-1 text-xs text-muted-foreground">
          .env loaded by `react-router dev` on its own: <strong>{String(loaderData.envLoadedByDevServer)}</strong>
        </div>
      </div>

      <Section title="1. Signed user tokens">
        <p>Server signed an RS256 token for this user (first 40 chars):</p>
        <code className="block break-all text-xs">{userToken.slice(0, 40)}…</code>
        <div className="flex flex-wrap gap-2">
          <Btn onClick={loadFeed}>Read my feed with my token (expect 200)</Btn>
          <Btn
            onClick={() =>
              knockFetch(
                `read ${someoneElse.name}'s feed with MY token`,
                `/v1/users/${someoneElse.id}/feeds/${feedChannelId}`
              )
            }
          >
            Read {someoneElse.name}’s feed with my token (expect 403)
          </Btn>
          <Btn
            onClick={() =>
              knockFetch("read my feed with NO token", `/v1/users/${knockUserId}/feeds/${feedChannelId}`, undefined, "")
            }
          >
            Read my feed with no token (expect 401/403)
          </Btn>
        </div>
      </Section>

      <Section title="2. Trigger a Discussion Reply (Node SDK)">
        <Form method="post" className="flex flex-wrap items-center gap-2">
          <input type="hidden" name="intent" value="trigger-reply" />
          <span>{me.name} replies; notify question author:</span>
          <UserSelect users={everyone} defaultValue={me.id} />
          <Btn type="submit">Trigger “{REPLY_WORKFLOW}”</Btn>
        </Form>
        <p className="text-xs text-muted-foreground">
          Send to yourself to see it land below, or to someone else and switch to them in DevUI.
        </p>
      </Section>

      <Section title="3. Headless feed API">
        {feed ? (
          <>
            <p>
              total <strong>{feed.meta.total_count}</strong> · unread{" "}
              <strong>{feed.meta.unread_count}</strong> · unseen <strong>{feed.meta.unseen_count}</strong>
            </p>
            <div className="flex flex-wrap gap-2">
              <Btn onClick={loadFeed}>Refresh</Btn>
              <Btn onClick={() => mark("batch seen", "/v1/messages/batch/seen", "POST", { message_ids: ids })}>
                Mark listed as seen (batch)
              </Btn>
              <Btn onClick={() => mark("batch read", "/v1/messages/batch/read", "POST", { message_ids: ids })}>
                Mark listed as read (batch)
              </Btn>
              <Btn
                onClick={() =>
                  mark("bulk read (all)", `/v1/channels/${feedChannelId}/messages/bulk/read`, "POST", {
                    user_ids: [knockUserId],
                  })
                }
              >
                Mark ALL as read (bulk)
              </Btn>
            </div>
            <ul className="divide-y rounded border">
              {feed.entries.length === 0 && <li className="p-3 text-muted-foreground">Feed is empty.</li>}
              {feed.entries.map((item) => (
                <li key={item.id} className="flex items-start justify-between gap-3 p-3">
                  <div>
                    <div
                      className={item.read_at ? "text-muted-foreground" : "font-semibold"}
                      dangerouslySetInnerHTML={{ __html: item.blocks.map((b) => b.rendered).join(" ") }}
                    />
                    <div className="text-xs text-muted-foreground">
                      {item.source.key} · {new Date(item.inserted_at).toLocaleTimeString()} ·{" "}
                      {item.seen_at ? "seen" : "UNSEEN"} · {item.read_at ? "read" : "UNREAD"}
                    </div>
                  </div>
                  <div className="flex shrink-0 gap-1">
                    {item.read_at ? (
                      <Btn onClick={() => mark("unread one", `/v1/messages/${item.id}/read`, "DELETE")}>Unread</Btn>
                    ) : (
                      <Btn onClick={() => mark("read one", `/v1/messages/${item.id}/read`, "PUT")}>Read</Btn>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p className="text-red-600">Feed did not load — see the call log.</p>
        )}
      </Section>

      <Section title="4. Preferences: new Enrollment → Instructor, off by default">
        <p>
          Environment default turns category “{ENROLLMENT_CATEGORY}” off. Trigger it for yourself: nothing should
          arrive until you opt in.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Form method="post" className="flex items-center gap-2">
            <input type="hidden" name="intent" value="trigger-enrollment" />
            <input type="hidden" name="recipientId" value={me.id} />
            <Btn type="submit">Trigger “{ENROLLMENT_WORKFLOW}” to me</Btn>
          </Form>
          {(["opt-in", "opt-out", "clear-prefs"] as const).map((intent) => (
            <Form method="post" key={intent}>
              <input type="hidden" name="intent" value={intent} />
              <Btn type="submit">{intent}</Btn>
            </Form>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">My effective preference set (as Knock returns it):</p>
        <Pre value={loaderData.preferences} />
      </Section>

      <Section title="State">
        <p className="text-xs text-muted-foreground">Last server action:</p>
        <Pre value={actionData ?? "none yet"} />
        <p className="text-xs text-muted-foreground">Browser → Knock call log (newest first):</p>
        <Pre value={log} />
      </Section>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-2 rounded border p-4">
      <h2 className="text-base font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function Btn(props: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      {...props}
      className="rounded border bg-background px-2 py-1 text-xs hover:bg-muted"
    />
  );
}

function UserSelect({
  users,
  defaultValue,
}: {
  users: { id: number; name: string; role: string }[];
  defaultValue: number;
}) {
  return (
    <select name="recipientId" defaultValue={defaultValue} className="rounded border bg-background px-2 py-1">
      {users.map((u) => (
        <option key={u.id} value={u.id}>
          {u.name} ({u.role})
        </option>
      ))}
    </select>
  );
}

function Pre({ value }: { value: unknown }) {
  return (
    <pre className="max-h-64 overflow-auto rounded bg-muted p-2 text-xs">{JSON.stringify(value, null, 2)}</pre>
  );
}
