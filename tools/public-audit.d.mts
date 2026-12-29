/** Shared by the public CLI and rendered-copy tests. */
export function auditTextHygiene(
  relPath: string,
  text: string,
  options?: { isLockOrNotice?: boolean, checkPath?: boolean }
): Array<{ ruleId: string, path: string, line: number, detail: string }>
