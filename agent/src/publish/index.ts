import type { AgentConfig } from "../config/env.js";
import type { Notifier } from "../notify.js";
import type { RoleId } from "../roles/ids.js";
import type { RoleDefinition } from "../roles/registry.js";
import type { Store } from "../store/types.js";
import { gateRunnerFor } from "./gates.js";
import { GitPublisher } from "./publisher.js";
import type { Publisher } from "./types.js";

export * from "./types.js";
export { GitPublisher, sshCommandFor } from "./publisher.js";
export { loadPublishConfig, PublishConfigError, type PublishConfig } from "./config.js";

/** Builds the real publisher from the validated startup config. */
export function createPublisher(
  config: Pick<AgentConfig, "dryRun" | "repoDir" | "instanceId" | "publish" | "gateIsolation" | "mode">,
  deps: { roles: Record<RoleId, RoleDefinition>; store: Store; notifier: Notifier },
  opts: { useLock?: boolean } = {},
): Publisher {
  return new GitPublisher({
    config: config.publish,
    repoDir: config.repoDir,
    dryRun: config.dryRun,
    instanceId: config.instanceId,
    gates: gateRunnerFor(config),
    useLock: opts.useLock,
    ...deps,
  });
}
