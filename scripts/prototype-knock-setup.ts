// PROTOTYPE — one-off Knock setup for the spike (issue #17). Throwaway.
// Creates the two workflows and the environment default preference set in Knock's
// Development environment through the Management API.
// Needs KNOCK_SERVICE_TOKEN in .env. Run: npx tsx scripts/prototype-knock-setup.ts
export {};

process.loadEnvFile(".env");

const token = process.env.KNOCK_SERVICE_TOKEN;
if (!token) throw new Error("KNOCK_SERVICE_TOKEN missing from .env");
const ENV = "development";

async function mapi(method: string, path: string, body?: unknown) {
  const res = await fetch(`https://control.knock.app/v1${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  console.log(`${method} ${path} → ${res.status}`);
  if (!res.ok) {
    console.log(text);
    throw new Error(`Management API call failed: ${method} ${path}`);
  }
  return text ? JSON.parse(text) : null;
}

const channels = await mapi("GET", `/channels?environment=${ENV}`);
const feedChannel = (channels.entries ?? channels).find(
  (c: { type: string }) => c.type === "in_app_feed"
);
if (!feedChannel) throw new Error("No in_app_feed channel found");
console.log(`in-app feed channel key: ${feedChannel.key}`);

const workflows = [
  {
    key: "discussion-reply",
    name: "Discussion Reply",
    categories: ["discussion-reply"],
    body: "**{{ actor.name }}** replied to your Discussion Question in *{{ lessonTitle }}*: {{ excerpt }}",
  },
  {
    key: "new-enrollment",
    name: "New Enrollment",
    categories: ["new-enrollment"],
    body: "**{{ actor.name }}** enrolled in *{{ courseTitle }}*",
  },
];

for (const w of workflows) {
  // A workflow's categories must already exist in the project's preference category catalog.
  for (const c of w.categories) await mapi("PUT", `/preference_categories/${c}`);
  await mapi(
    "PUT",
    `/workflows/${w.key}?environment=${ENV}&commit=true&commit_message=${encodeURIComponent("Prototype spike: " + w.name)}`,
    {
      workflow: {
        name: w.name,
        categories: w.categories,
        steps: [
          {
            ref: "in_app_feed_1",
            type: "channel",
            channel_key: feedChannel.key,
            // Knock requires exactly one of action_url / action_buttons on a feed template.
            template: { markdown_body: w.body, action_url: "{{ vars.app_url }}" },
          },
        ],
      },
    }
  );
}

// Off by default: turn the category's channel types off (not the whole category),
// so a user's channel-level opt-in can override it.
await mapi("PUT", `/environments/${ENV}/defaults`, {
  preference_set: {
    categories: {
      "new-enrollment": { channel_types: { in_app_feed: false, email: false } },
    },
  },
});

console.log("Done. Workflows committed and default preference set written.");
