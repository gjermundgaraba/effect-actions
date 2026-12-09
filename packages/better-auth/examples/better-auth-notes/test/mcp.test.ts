import { SqliteClient } from "@effect/sql-sqlite-node";
import { describe, expect, it } from "@effect/vitest";
import * as Testing from "@gjermundgaraba/effect-actions-better-auth/Testing";
import * as ActionMcp from "@gjermundgaraba/effect-actions/ActionMcp";
import * as Stored from "@gjermundgaraba/effect-actions/Stored";
import * as CoreTesting from "@gjermundgaraba/effect-actions/Testing";
import { Effect, Layer } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

import { Auth, mcpResource } from "../src/identity/auth.js";
import { WhoAmI } from "../src/identity/Identity.js";
import { Notes } from "../src/notes/Notes.js";
import { layerNoteStore } from "../src/platform/notes.js";
import { routes } from "../src/routes.js";

const served = CoreTesting.layer(routes).pipe(
  Layer.provide(Layer.effectDiscard(Auth.migrate)),
  Layer.provideMerge(Auth.layer),
  Layer.provideMerge([layerNoteStore, Stored.layerIdempotency]),
  Layer.provide(SqliteClient.layer({ filename: ":memory:" }))
);

const redirectUri = "http://127.0.0.1:8765/callback";
const verifier = "a-code-verifier-an-mcp-client-makes-for-each-sign-in";

const accessTokenFor = (headers: Headers) =>
  Effect.gen(function* () {
    const { api } = yield* Auth;

    const client = yield* api(
      async (endpoints) =>
        await endpoints.adminCreateOAuthClient({
          headers,
          body: {
            application_type: "native",
            token_endpoint_auth_method: "none",
            redirect_uris: [redirectUri],
            skip_consent: true,
            scope: "notes",
          },
        })
    );

    const challenge = Buffer.from(
      yield* Effect.promise(
        async () =>
          await crypto.subtle.digest(
            "SHA-256",
            new TextEncoder().encode(verifier)
          )
      )
    ).toString("base64url");

    const authorized = yield* api(
      async (endpoints) =>
        await endpoints.oauth2Authorize({
          headers,
          body: {},
          query: {
            response_type: "code",
            client_id: client.client_id,
            redirect_uri: redirectUri,
            scope: "notes",
            state: "state",
            code_challenge: challenge,
            code_challenge_method: "S256",
            resource: mcpResource,
          },
          asResponse: true,
        })
    );

    const code = new URL(
      authorized.headers.get("location") ?? ""
    ).searchParams.get("code");

    const { access_token } = yield* api(
      async (endpoints) =>
        await endpoints.oauth2Token({
          body: {
            grant_type: "authorization_code",
            code: code ?? "",
            redirect_uri: redirectUri,
            client_id: client.client_id,
            code_verifier: verifier,
            resource: mcpResource,
          },
        })
    );

    return access_token;
  });

const json = (path: string) =>
  Effect.flatMap(HttpClient.get(path), (response) => response.json);

describe("the notes over MCP, signed in through OAuth", () => {
  it.effect(
    "serves a user's notes to the access token their MCP client got for the endpoint",
    () =>
      Effect.gen(function* () {
        const ada = yield* Testing.signedIn(Auth, { email: "ada@example.com" });
        const token = yield* accessTokenFor(ada.headers);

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
          yield* json("/.well-known/oauth-protected-resource/mcp")
        ).toMatchObject({
          resource: mcpResource,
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
