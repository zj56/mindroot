# Sync protocol

The contract between the app and the Mindroot sync server. The client side is in `src/sync/` (`cloudApi.ts` has one method for each call below). The server is not part of this repository.

All calls are under `/api/v1`. A map is its file text (see [features.md](features.md)); the server stores it as it is.

## Signing in

A request is signed in in one of two ways:

- **Cookie** (the web app, when the app and the API share one address). The cookie `mr_session` is `HttpOnly; Secure; SameSite=Lax`. A request that changes something must also send the header `X-Mindroot-Client: web`.
- **Bearer token** (the desktop and mobile apps, and a web app on another address). Header `Authorization: Bearer <token>`. The token is kept in the secret store of the app.

| Call | Answer |
|---|---|
| `POST /auth/link` `{email}` | `202`, always (no hint if the account exists). Sends the link `<address of the web app>/app/#/auth/<token>`. The token is 43 characters. A link works one time and expires in 15 minutes. |
| `POST /auth/link/peek` `{token}` | `{email}`. Whose link is this? It does not use the link up. The app asks the person before it signs in from a link it did not ask for. |
| `POST /auth/link/verify` `{token, device}` | `{token, user:{id,email,plan}}`. `token` is `null` when the cookie was set (request with `X-Mindroot-Client: web`). |
| `POST /auth/logout` | Ends the session. |
| `GET /me` | `{id, email, plan, usage:{bytes, storageBytes, maps, maxMaps, unlimited}, billing:{enabled, customer}}` |
| `DELETE /me` | `{ok, purgeAfterDays}`. The account cannot sign in again; its data is removed after 30 days. |

Passkeys (WebAuthn, usernameless): `POST /auth/passkey/register/start` → `{options}`; `…/register/finish` `{credential, name}` → `{id, name}`; `POST /auth/passkey/login/start` → `{challengeId, options}`; `…/login/finish` `{challengeId, credential, device}` → the same answer as `link/verify`; `GET /me/passkeys` → `[{id, name, createdAt}]`; `DELETE /me/passkeys/{id}`. `options` and `credential` are the WebAuthn JSON, binary values in base64url.

## Maps

| Call | |
|---|---|
| `GET /changes?since=<seq>&limit=<n>` | `{changes:[{id, rev, deleted, size, updatedAt, seq}], cursor, more}`. `seq` is one increasing number for the account. At most 500 a page; follow `more`. |
| `GET /maps/{id}` | The map text (`text/plain; charset=utf-8`) and `ETag: "<rev>"`. `404` for a deleted map. |
| `PUT /maps/{id}` | Header `If-Match: <rev>` is **required**: the revision the client started from, `0` for a new map. Body = the text. `200 {rev, seq}`. If the server is further: `409 {error:"conflict", message, rev, text, deleted}` with the current text, and nothing is written. |
| `DELETE /maps/{id}` | Optional `If-Match: <rev>`. With it, a map that changed since is not deleted: `409` as above. A tombstone (revision + 1, no text) stays for 90 days so other devices learn of the delete. |
| `GET /maps/{id}/revisions`, `GET /maps/{id}/revisions/{rev}` | Version history: the current revision and the newest 30 younger than 90 days. |

A map id is 1 to 64 of `A-Z a-z 0-9 _ -`. A map text is UTF-8, has no NUL character, and is at most **5 MB**.

## Images

`HEAD`, `GET`, `PUT /assets/<sha256 in lower case hex>.<png|jpg|webp|gif>`. The server checks that the bytes match the hash and that the first bytes match the file type. At most **10 MB**. An image is uploaded before the map that uses it.

## Export and billing

`GET /export` is a zip: `maps/<id>.jsonl` and `assets/<name>`. `POST /billing/checkout` and `POST /billing/portal` answer `{url}`, the address of the payment page (the app opens it in the browser of the system); they answer `404` when the server sells no plan.

## Errors

JSON `{"error": <code>, "message": <words for a person>}`. A quota error also has `what` (`storage`, `maps` or `assets`), `used` and `limit`.

| Code | Status | |
|---|---|---|
| `bad_request` | 400 | |
| `unauthorized` | 401 | no session, or a link that is used, expired or unknown |
| `quota_exceeded` | 402 | the plan is full; reading, export and delete still work |
| `not_found` | 404 | |
| `conflict` | 409 | see `PUT` and `DELETE` |
| `too_large` | 413 | |
| `rate_limited` | 429 | |
| `upstream` | 502 | the payment service did not answer |

## What the client does

1. **Pull.** `GET /changes?since=<cursor>` until `more` is false. For each change: if the revision is the one the client already has, skip it. If the local map is unchanged since its *base* (the text and revision at the last sync), take the server's. If both changed, merge the three (base, local, server) with the same merge as Git sync. If the server deleted a map that was edited here, keep it.
2. **Push.** For each local map that differs from its base: upload its images, then `PUT` with `If-Match`. On `409`, merge with the text in the answer and `PUT` again, up to 4 times. A map deleted here is sent with `DELETE` and `If-Match`; on `409` the map is restored (an edit beats a delete).
3. **Store** the new base of a map only after the server accepted it, and the cursor only if every map in the pull worked.

The base and the cursor are kept in the browser database of the device and are never synced. Without them the client merges without a base: it can report more conflicts, and loses nothing.
