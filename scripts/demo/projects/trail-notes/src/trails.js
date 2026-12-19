/** The log with one more trail: its name and how far it is, in km. */
export function addTrail(trails, { name, km }) {
  if (!name || !(km > 0)) throw new Error('A trail needs a name and a distance in km');
  return [...trails, { name, km }];
}

export const totalKm = (trails) => trails.reduce((sum, trail) => sum + trail.km, 0);

export const formatKm = (km) => `${km.toFixed(1)} km`;
