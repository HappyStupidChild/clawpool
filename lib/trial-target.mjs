import {createHash} from 'node:crypto';

// Compare the dispatch target seen in the read-only report with the
// current target. This is an optimistic concurrency check, never a grant.
// Heartbeat timestamps, load and unrelated agents change independently.
export function trialVersion(node,agent) {
  const machine=node.machine;
  const entry=machine?.agents?.find(a=>a?.id===agent);
  const identity=['trial/v1',node.id,agent,machine?.fingerprint,node.workerVersion,
    machine?.version,machine?.model,entry?.model];
  return createHash('sha256').update(JSON.stringify(identity)).digest('hex');
}
