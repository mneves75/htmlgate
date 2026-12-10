import type { ExecutionContext } from "@cloudflare/workers-types";

export abstract class WorkerEntrypoint<Env = unknown, Props = unknown> {
  constructor(
    protected ctx: ExecutionContext<Props>,
    protected env: Env,
  ) {}
}
