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

export function timingSamples(value) {
  if (!Array.isArray(value)) return [];
  return value
    .filter((row) => row && fields.every((key) => Number.isFinite(row[key]) && row[key] >= 0))
    .map((row) => Object.fromEntries(fields.map((key) => [key, row[key]])));
}

export function collectQaTiming(logRows) {
  samples.push(...timingSamples(logRows.filter((row) => row?.msg === 'qa timing')));
}

export function takeQaTiming() {
  return samples.splice(0);
}
