import { SqliteClient } from "@effect/sql-sqlite-node";
import { describe, expect, it } from "@effect/vitest";
import * as Testing from "@gjermundgaraba/effect-actions-better-auth/Testing";
import * as Action from "@gjermundgaraba/effect-actions/Action";
import * as ActionHttp from "@gjermundgaraba/effect-actions/ActionHttp";
import * as ActionMcp from "@gjermundgaraba/effect-actions/ActionMcp";
import * as CoreTesting from "@gjermundgaraba/effect-actions/Testing";
import { Effect, Layer } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

import { Http } from "../src/Api.js";
import { Auth } from "../src/identity/auth.js";
import { WhoAmI } from "../src/identity/Identity.js";
import { Notes } from "../src/notes/Notes.js";
import { layerNoteStore } from "../src/platform/notes.js";
import { routes } from "../src/routes.js";

const served = CoreTesting.layer(routes).pipe(
  Layer.provide(Layer.effectDiscard(Auth.migrate)),
  Layer.provideMerge(Auth.layer),
  Layer.provide(layerNoteStore),
  Layer.provide(SqliteClient.layer({ filename: ":memory:" }))
);

describe("the notes, signed in with Better Auth", () => {
  it.effect("refuses a caller with no session", () =>
    Effect.gen(function* () {
      const anyone = yield* ActionHttp.client(Http);

      expect(yield* Effect.flip(anyone.whoAmI())).toBeInstanceOf(
        Action.Unauthenticated
      );
    }).pipe(Effect.provide(served))
  );

  it.effect(
    "serves one user's notes to their cookie over HTTP and their token over MCP",
    () =>
      Effect.gen(function* () {
        const ada = yield* Testing.signedIn(Auth, { email: "ada@example.com" });

        const http = yield* ActionHttp.client(Http, {
          transformClient: HttpClient.mapRequest(
            HttpClientRequest.setHeaders(ada.headers)
          ),
        });

        const mcp = yield* ActionMcp.client([...Notes, WhoAmI], {
          transformClient: HttpClient.mapRequest(
            HttpClientRequest.bearerToken(ada.token)
          ),
        });

        const note = yield* http.createNote({ title: "Plan" });

        expect(yield* mcp.listNotes()).toStrictEqual([note]);
        expect(yield* mcp.whoAmI()).toStrictEqual({
          id: ada.user.id,
          email: "ada@example.com",
        });
      }).pipe(Effect.provide(served))
  );
});
