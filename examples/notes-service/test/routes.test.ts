import { describe, expect, it } from "@effect/vitest";
import * as Action from "@gjermundgaraba/effect-actions/Action";
import * as ActionHttp from "@gjermundgaraba/effect-actions/ActionHttp";
import * as ActionMcp from "@gjermundgaraba/effect-actions/ActionMcp";
import * as Testing from "@gjermundgaraba/effect-actions/Testing";
import { Effect, Layer } from "effect";
import { HttpClient, HttpClientError, HttpClientRequest } from "effect/http";

import { Http } from "../src/Api.js";
import { Notes } from "../src/notes/Notes.js";
import { NoteStore } from "../src/notes/store.js";
import { routes } from "../src/routes.js";
import { GetStatus } from "../src/status/Status.js";

const served = Testing.layer(routes).pipe(
  Layer.provide([NoteStore.layerMemory, Action.layerIdempotency])
);

const as = (token: string) => ({
  transformClient: HttpClient.mapRequest(HttpClientRequest.bearerToken(token)),
});

describe("the service, over HTTP and MCP", () => {
  it.effect("serves the host's own routes beside the actions'", () =>
    Effect.gen(function* () {
      const health = yield* HttpClient.get("/healthz");
      const openApi = yield* HttpClient.get("/api/openapi.json");

      expect(yield* health.text).toBe("ok");
      expect(yield* openApi.text).toContain('"/api/createNote"');
    }).pipe(Effect.provide(served))
  );

  it.effect(
    "retries a committed HTTP write over MCP after its response is lost",
    () =>
      Effect.gen(function* () {
        const http = yield* ActionHttp.client(Http, {
          transformClient: (client) =>
            client.pipe(
              as("ada").transformClient,
              HttpClient.transform((response, request) =>
                response.pipe(
                  Effect.andThen(
                    Effect.fail(
                      new HttpClientError.HttpClientError({
                        reason: new HttpClientError.TransportError({
                          request,
                          description: "Response lost after commit",
                        }),
                      })
                    )
                  )
                )
              )
            ),
        });

        const mcp = yield* ActionMcp.client([GetStatus, ...Notes], as("ada"));
        const input = { requestId: "plan", title: "Plan", body: "Draft" };

        expect(yield* Effect.flip(http.createNote(input))).toBeInstanceOf(
          HttpClientError.HttpClientError
        );
        expect(yield* mcp.getStatus()).toStrictEqual({
          service: "notes-service",
          notes: 1,
        });

        const replay = yield* mcp.createNote(input);

        expect(replay).toMatchObject({
          title: "Plan",
          body: "Draft",
          revision: 1,
        });
        expect(yield* mcp.listNotes()).toStrictEqual({
          notes: [{ id: replay.id, title: "Plan" }],
        });
      }).pipe(Effect.provide(served))
  );
});
