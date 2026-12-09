import type { Prompt } from "effect/ai";

export const openApprovals = ({ content: messages }: Prompt.Prompt) => {
  const said = messages.flatMap((message) =>
    message.role === "assistant" ? message.content : []
  );

  const told = messages.flatMap((message) =>
    message.role === "tool" ? message.content : []
  );

  const answered = new Set(
    told.flatMap((part) =>
      part.type === "tool-approval-response" ? [part.approvalId] : []
    )
  );

  const ran = new Set(
    told.flatMap((part) => (part.type === "tool-result" ? [part.id] : []))
  );

  const calls = new Map(
    said.flatMap((part) =>
      part.type === "tool-call" ? [[part.id, part] as const] : []
    )
  );

  const requests = said
    .filter((part) => part.type === "tool-approval-request")
    .filter(
      ({ approvalId }, place, all) =>
        all.findLastIndex((later) => later.approvalId === approvalId) === place
    );

  return requests.flatMap(({ approvalId, toolCallId }) => {
    const call = calls.get(toolCallId);

    return call === undefined || answered.has(approvalId) || ran.has(toolCallId)
      ? []
      : [{ approvalId, toolCallId, name: call.name, params: call.params }];
  });
};
