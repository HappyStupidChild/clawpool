// Temporal replays this module. Keep I/O and credentials inside worker activities.
const { proxyActivities, sleep, ApplicationFailure } = require('@temporalio/workflow');
const api = proxyActivities({
  startToCloseTimeout: '20s',
  scheduleToCloseTimeout: '90s',
  retry: { initialInterval: '2s', maximumInterval: '10s', maximumAttempts: 4 }
});

async function dispatchTask(input) {
  const id = await api.submit(input);
  const deadline = Date.now() + 600000;
  while (Date.now() < deadline) {
    const status = await api.status(id);
    if (status === 'succeeded') return {id, status};
    await sleep('5s');
  }
  throw ApplicationFailure.nonRetryable('任务可能仍在执行，请在 ClawPool 核查 ' + id, 'PoolTimeout');
}

module.exports = {dispatchTask};
