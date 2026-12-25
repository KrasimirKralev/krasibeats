// The page is opened as /#t=<token> (main window) or /#view=agent&t=<token> (pop-out agent).

export interface Route {
  token: string;
  view: 'main' | 'agent';
}

export function parseHash(hash: string): Route {
  const params = new URLSearchParams(hash.replace(/^#/, ''));
  return {
    token: params.get('t') ?? '',
    view: params.get('view') === 'agent' ? 'agent' : 'main',
  };
}

export function agentWindowHash(token: string): string {
  return `#view=agent&t=${encodeURIComponent(token)}`;
}
