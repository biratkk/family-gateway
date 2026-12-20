interface RawRequestState {
  aborted?: boolean;
  socket?: { destroyed?: boolean } | null;
}

interface RawReplyState {
  destroyed?: boolean;
  writableEnded?: boolean;
  socket?: { destroyed?: boolean } | null;
}

export function isDownstreamClosed(request: RawRequestState, reply: RawReplyState): boolean {
  return (
    request.aborted === true ||
    request.socket?.destroyed === true ||
    reply.destroyed === true ||
    reply.writableEnded === true ||
    reply.socket?.destroyed === true
  );
}
