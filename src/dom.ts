// Element lookups that fail loudly if the markup and code drift apart.

export function byId<T extends HTMLElement = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing #${id}`);
  return el as T;
}

export function role<T extends HTMLElement = HTMLElement>(root: ParentNode, name: string): T {
  const el = root.querySelector<T>(`[data-role="${name}"]`);
  if (!el) throw new Error(`Missing [data-role="${name}"]`);
  return el;
}
