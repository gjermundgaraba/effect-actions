import { Effect, Option, Schema } from "effect";
import { McpSchema } from "effect/ai";
import type { McpServer } from "effect/ai";

import type { Codec } from "../contract/codec.js";
import { progressSink } from "../contract/progress.js";
import type { CallOptions, Reporting } from "../contract/progress.js";

const progressKey = "io.github.gjermundgaraba.effect-actions/progress";

const tokenOf = Schema.decodeUnknownOption(McpSchema.ProgressToken);

export const progressNotifier = (
  notifications: McpServer.McpServer["Service"]["notifications"],
  progress: Codec
): Effect.Effect<Reporting | undefined, never, McpSchema.McpRequestContext> =>
  Effect.map(
    Effect.service(McpSchema.McpRequestContext),
    ({ requestMetadata }) => {
      const maybeProgressToken = tokenOf(requestMetadata?.progressToken);

      if (Option.isNone(maybeProgressToken)) {
        return;
      }

      const encode = Schema.encodeUnknownEffect(Schema.toCodecJson(progress));
      let sent = 0;

      return {
        progress: (value) =>
          encode(value).pipe(
            Effect.orDie,
            Effect.flatMap((json) => {
              sent += 1;

              return notifications["notifications/progress"]({
                progressToken: maybeProgressToken.value,
                progress: sent,
                message: JSON.stringify(json),
                _meta: { [progressKey]: json },
              });
            })
          ),
      };
    }
  );

const Notified = Schema.fromJsonString(
  Schema.Struct({
    method: Schema.Literal("notifications/progress"),
    params: Schema.Struct({
      _meta: Schema.Struct({ [progressKey]: Schema.Json }),
    }),
  })
);

const notifiedOf = Schema.decodeUnknownOption(Notified);

export const progressOf = (data: string): Option.Option<Schema.Json> =>
  Option.map(
    notifiedOf(data),
    (notified) => notified.params._meta[progressKey]
  );

export const decodedSink = (
  progress: Codec | undefined,
  onProgress: CallOptions<unknown>["onProgress"]
): Reporting | undefined => {
  const sink = progressSink(onProgress);

  if (progress === undefined || sink === undefined) {
    return undefined;
  }

  const decode = Schema.decodeUnknownEffect(Schema.toCodecJson(progress));

  return {
    progress: (json) =>
      Effect.matchEffect(decode(json), {
        onFailure: (error) =>
          Effect.logWarning("A progress value did not decode", error),
        onSuccess: sink.progress,
      }),
  };
};
