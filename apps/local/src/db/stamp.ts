/**
 * `20261204T213643180Z`: UTC, and safe in a Windows file name. Every backup's name carries one, so the
 * migration backups and the worker's daily backups sort together by name.
 */
export function utcStamp(date: Date): string {
  return date.toISOString().replace(/[-:.]/g, '')
}
