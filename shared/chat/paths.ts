/** Paths belong to the daemon, which can run a different OS from the sidebar. */
export function chatPathKey(path: string): string {
  if (/^(?:[a-z]:[\\/]|[\\/]{2}[^\\/])/i.test(path)) {
    return path.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  }
  return path.replace(/\/+$/, "");
}

export function chatProjects(
  byRoot: readonly { key: string; items: readonly { key: string; hostId: string }[] }[],
  dirs: ReadonlyMap<string, string>,
) {
  const keys = new Map<string, boolean>();
  const registered = new Set<string>();
  for (const group of byRoot) {
    const root = chatPathKey(group.key);
    for (const ref of group.items) {
      if (dirs.get(ref.hostId) !== root) continue;
      keys.set(ref.key, true);
      registered.add(ref.hostId);
    }
  }
  return { keys, registered };
}
