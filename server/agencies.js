// Default numbers are the public ones: 112 (India's emergency line) and 108 (Assam's ambulance line).
// Nothing dials or sends by itself. See dispatch.js.
export const AGENCIES = [
  { id: 'police', name: 'Police', role: 'Law enforcement and crowd control', phone: '112' },
  { id: 'ambulance', name: 'Ambulance', role: 'Medical response', phone: '108' },
  { id: 'fire', name: 'Fire and rescue', role: 'Fire, rescue and flood', phone: '112' },
  { id: 'traffic', name: 'Traffic support', role: 'Diversions, signals and towing', phone: '' },
  { id: 'municipal', name: 'Municipal services', role: 'Roads, lighting and stray cattle', phone: '' },
  { id: 'forest', name: 'Forest department', role: 'Wild animals near roads', phone: '' }
];

// severity: critical > high > medium > low. ackSeconds: how long before an untouched alert escalates.
export const INCIDENT_TYPES = {
  accident: { title: 'Possible road accident', severity: 'critical', agencies: ['police', 'ambulance', 'traffic'] },
  fire: { title: 'Possible fire or smoke', severity: 'critical', agencies: ['fire', 'ambulance', 'police'] },
  medical: { title: 'Person may need medical help', severity: 'critical', agencies: ['ambulance', 'police'] },
  elephant: { title: 'Elephant near the road', severity: 'critical', agencies: ['forest', 'police', 'traffic'] },
  violence: { title: 'Possible fight or assault', severity: 'critical', agencies: ['police', 'ambulance'] },
  flood: { title: 'Water over the road', severity: 'high', agencies: ['fire', 'municipal', 'traffic'] },
  congestion: { title: 'Heavy congestion', severity: 'high', agencies: ['traffic', 'police'] },
  overcrowded: { title: 'Overcrowded e-rickshaw', severity: 'high', agencies: ['police', 'traffic'] },
  triple_riding: { title: 'Three riders on one bike', severity: 'medium', agencies: ['police'] },
  no_helmet: { title: 'Rider without a helmet', severity: 'medium', agencies: ['police'] },
  crowd: { title: 'Large crowd forming', severity: 'medium', agencies: ['police', 'traffic'] },
  cattle: { title: 'Cattle on the road', severity: 'medium', agencies: ['municipal', 'traffic'] },
  stopped_vehicle: { title: 'Vehicle stopped in view', severity: 'low', agencies: ['traffic'] },
  other: { title: 'Incident reported by operator', severity: 'medium', agencies: ['police'] }
};

export const SEVERITIES = ['critical', 'high', 'medium', 'low'];
export const ACK_SECONDS = { critical: 60, high: 180, medium: 900, low: 3600 };
