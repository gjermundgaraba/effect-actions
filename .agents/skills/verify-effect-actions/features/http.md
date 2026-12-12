# HTTP routes

`ActionHttp` serves each action as a JSON `POST` route, with the contract's declared errors as their statuses and the schemes its descriptor declares. notes-service uses Bearer at `/api`.

## Sub-features

- `http-call` calls an action and reads its answer.
- `http-refuse` refuses a missing token (401), a missing scope (403) and a body that isn't JSON (415).
- `http-idempotent` answers a repeated `requestId` as the first call was.
- `http-openapi` publishes the binding as an OpenAPI document.

## How to get to it (user POV)

A caller posts JSON to `/api/<action>` with `Authorization: Bearer <token>`. The demo tokens are `ada` and `grace` (read and write) and `reader` (read only).

## Driving it with curl

Preconditions: notes-service is launched on `$B` (`B=http://127.0.0.1:3417`) and `/healthz` answers `ok`.

- **Create.** `curl -s -X POST $B/api/createNote -H 'authorization: Bearer ada' -H 'content-type: application/json' -d '{"title":"Plan","body":"First draft","requestId":"verify-1"}'` answers the note with an `id` and `"revision":1`.
- **Repeat it.** The same command again answers the same `id`. Change only `title` and the server returns `InvalidInput` (400).
- **Read it back.** `listNotes` with `-d '{}'` as `ada` lists that one note; as `grace` it answers `{"notes":[]}`, since notes belong to their user.
- **Refusals.** Add `-w ' %{http_code}'`. `createNote` as `reader` answers `{"_tag":"Forbidden","message":"Requires notes:write.","scopes":["notes:write"]} 403`; `listNotes` with no `authorization` answers `{"_tag":"Unauthenticated",…} 401`; `listNotes` as `ada` with no `content-type` answers `Unsupported content-type: … 415`.
- **OpenAPI.** `curl -s $B/api/openapi.json | jq -r '.paths | keys[]'` lists one path per action, `/api/createNote` among them.

## Gotchas

- Every route is a `POST`, a read too.
- `curl -d` without `-H 'content-type: application/json'` sends a form type, which is refused with 415 before the handler runs.
- The store is in memory: a restart empties it.
