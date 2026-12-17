export function utcMinute(moment: string | number): string {
  const at = new Date(moment);
  if (Number.isNaN(at.getTime())) return 'an unknown date';
  return `${at.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}
