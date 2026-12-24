// What went wrong with a call to a service, in words for whoever asked, and whose it is: one item's (it's gone, or the
// service won't take it), the service's own (it refuses our key, or asks us to wait), or either's: no answer, or an error
// of the server's. What's done with the rest rests on it (apart.ts).
export type Whose = "item" | "service" | "either";
export class CallProblem extends Error {
  whose: Whose;
  constructor(message: string, whose: Whose = "either") {
    super(message);
    this.whose = whose;
  }
}
// The repository's host, or git with it.
export class HostProblem extends CallProblem {}

export function whoseOf({ status, headers }: { status: number; headers: Headers }): Whose {
  if (status === 401 || status === 429) return "service";
  // GitHub says with a 403 that its limit is used up, and also that one issue is locked.
  if (status === 403) return headers.has("retry-after") || headers.get("x-ratelimit-remaining") === "0" ? "service" : "either";
  return status >= 300 && status < 500 && status !== 408 ? "item" : "either";
}
