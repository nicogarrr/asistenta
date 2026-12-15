// Process-local handoff from the QA daemon logs to one child case's report.
const fields = [
  'agentMs',
  'modelOnlyMs',
  'toolOnlyMs',
  'overlapMs',
  'otherMs',
  'modelStreams',
  'toolCalls',
  'openModelStreams',
  'openToolCalls',
];
const samples = [];

function milestone(value, agentMs) {
  return Number.isFinite(value) && value >= 0 && value <= agentMs ? value : null;
}

export function timingSamples(value) {
  if (!Array.isArray(value)) return [];
  return value
    .filter((row) => row && fields.every((key) => Number.isFinite(row[key]) && row[key] >= 0))
    .map((row) =>
      Object.fromEntries([
        ...fields.map((key) => [key, row[key]]),
        ['firstAssistantTextMs', milestone(row.firstAssistantTextMs, row.agentMs)],
        [
          'firstToolStartMs',
          row.toolCalls > 0 ? milestone(row.firstToolStartMs, row.agentMs) : null,
        ],
      ]),
    );
}

export function collectQaTiming(logRows) {
  samples.push(...timingSamples(logRows.filter((row) => row?.msg === 'qa timing')));
}

export function takeQaTiming() {
  return samples.splice(0);
}
