# Cloud sync

Cloud sync keeps your maps in step on every device: a phone, a tablet, a computer, the browser. It is **optional and off by default**. Without it, Mindroot needs no account and nothing leaves your device.

- It works offline. Every device keeps a full copy and you edit as usual. When the connection is back, the changes merge idea by idea.
- It uses the same merge as [Git sync](sync.md), so two devices that edit different ideas never clash.
- A vault uses **one** sync: Git sync or Cloud sync. Turning one on turns the other off.
- Cloud sync is a hosted service with a free plan and a paid plan. The app, and Git sync, stay free.

## What the server can see

**The server stores your maps as they are, and it can read them.** This allows version history and the export. It also means you must trust the service with your maps. If that is not acceptable, use [Git sync](sync.md) with your own repository, or do not sync. The Cloud sync panel in the app says this too.

What is stored for an account:

| Data | Why | How long |
|---|---|---|
| Your email address | Sign-in links, the account | Until you delete the account |
| Every map (text), the last 30 versions or 90 days of each | The maps, and version history | A deleted map is removed from the server at once; a small marker (no text) stays 90 days so other devices learn of the delete |
| Your images | The maps that use them | While a map uses them, and until you delete the account |
| Sessions (a hash of a random token, the device name, the last time used) | To stay signed in | 90 days after the last use |
| Passkeys (the public key only) | Sign in without email | Until you remove them |
| For the paid plan: a Stripe customer id | Billing. Card details are only ever seen by Stripe | Until you delete the account |

No analytics, no advertising, and no third party gets your maps. Account deletion removes everything within 30 days. The protocol offers an export of all your maps (a zip) first; see [sync-protocol.md](sync-protocol.md).

## Using it

1. **Settings → Cloud sync.** Enter your email and press **Send sign-in link**. No password.
2. Open the link from the email in the same browser. In the desktop app, copy the link and paste it into the panel.
3. If you did **not** ask for the link on this device, the app tells you which account the link belongs to and asks before it signs in. A link someone else made would copy your maps to their account.
4. Maps sync on start, every few minutes, about 30 seconds after you stop editing, when you close the app, and on **Sync now**.
5. On the web, add a **passkey** (Passkeys section): then **Sign in with a passkey** needs no email, only your fingerprint, face or screen lock.

Good to know:

- If one device deletes a map that another device edited, the map **stays** (the edit wins).
- A map that cannot sync (over 5 MB, or the plan is full) is listed in the panel with the reason; every other map still syncs.
- Signing out keeps the maps on the device and on the server.
- Changing the server address (Advanced) signs the device out: a sign-in belongs to one server. Only do it if your organisation runs its own Mindroot server.

## Plans

| | Free | Paid |
|---|---|---|
| Storage (all versions of all maps, and images) | 100 MB | 5 GB |
| Maps | 200 | 20,000 |
| One map | 5 MB | 5 MB |
| One image | 10 MB | 10 MB |

Over a limit you can still read, export and delete; you cannot add until you are back under it. If the paid plan ends, nothing is deleted. On the paid plan, **Manage plan** opens the payment page (Stripe) to change the card, see invoices or cancel.

## How it works

Every map is stored with a **revision number**. A save says which revision it started from. If the server has a newer one it answers with its text, and the app merges and saves again. The text a device last agreed on (the *base*) is kept in the browser database of the device and is never synced. The details are in [sync-protocol.md](sync-protocol.md).

Desktop and mobile apps cannot open network connections from the web view, so they use one Rust command (`cloud_request`) that sends the request and returns the answer. It only sends a few headers and follows no redirects.
