import { SqliteClient } from "@effect/sql-sqlite-node";
import { describe, expect, it } from "@effect/vitest";
import * as Testing from "@gjermundgaraba/effect-actions-better-auth/Testing";
import * as ActionMcp from "@gjermundgaraba/effect-actions/ActionMcp";
import * as Stored from "@gjermundgaraba/effect-actions/Stored";
import * as CoreTesting from "@gjermundgaraba/effect-actions/Testing";
import { Effect, Layer } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

import { WhoAmI } from "../src/identity/Identity.js";
import { Notes } from "../src/notes/Notes.js";
import { Auth, serverResource } from "../src/platform/better-auth.js";
import { layerNoteStore } from "../src/platform/notes.js";
import { routes } from "../src/routes.js";

const served = CoreTesting.layer(routes).pipe(
  Layer.provide(Layer.effectDiscard(Auth.migrate)),
  Layer.provideMerge(Auth.layer),
  Layer.provideMerge([layerNoteStore, Stored.layerIdempotency]),
  Layer.provide(SqliteClient.layer({ filename: ":memory:" }))
);

const json = (path: string) =>
  Effect.flatMap(HttpClient.get(path), (response) => response.json);

describe("the notes over MCP, signed in through OAuth", () => {
  it.effect(
    "serves a user's notes to the access token their MCP client got for the endpoint",
    () =>
      Effect.gen(function* () {
        const ada = yield* Testing.signedIn(Auth, { email: "ada@example.com" });

        const token = yield* Testing.accessToken(Auth, ada, {
          resource: serverResource,
        });

        const mcp = yield* ActionMcp.client([...Notes, WhoAmI], {
          transformClient: HttpClient.mapRequest(
            HttpClientRequest.bearerToken(token)
          ),
        });

        expect(yield* mcp.whoAmI()).toStrictEqual({
          id: ada.user.id,
          email: "ada@example.com",
        });
        expect(
          (yield* mcp.listNotes()).map(({ title }) => title)
        ).toStrictEqual(["Welcome"]);
      }).pipe(Effect.provide(served))
  );

  it.effect(
    "publishes the endpoint's resource and its authorization server for an MCP client's discovery",
    () =>
      Effect.gen(function* () {
        expect(
          yield* json("/.well-known/oauth-protected-resource")
        ).toMatchObject({
          resource: "http://localhost:3000/",
          authorization_servers: ["http://localhost:3000/api/auth"],
        });
        expect(
          yield* json("/.well-known/oauth-authorization-server/api/auth")
        ).toMatchObject({
          issuer: "http://localhost:3000/api/auth",
          token_endpoint: "http://localhost:3000/api/auth/oauth2/token",
        });
      }).pipe(Effect.provide(served))
  );
});
