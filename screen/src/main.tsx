import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { AgentRoot, App } from './App.tsx';
import { startAgentSync } from './api/agent.ts';
import { setToken } from './api/client.ts';
import { connect } from './api/events.ts';
import { parseHash } from './api/hash.ts';
import { shell } from './api/shell.ts';
import { resolveToken } from './api/startup.ts';
import './styles/fonts.css';
import './styles/tokens.css';
import './styles/cream.css';
import './styles/night.css';
import './styles/app.css';
import './styles/arrange.css';
import './styles/song.css';
import './styles/devices.css';
import './styles/groups.css';

// The main window and the pop-out agent window start the same way: token first, then the page.
async function start(): Promise<void> {
  const route = parseHash(location.hash);
  const { token, source } = await resolveToken(shell(), location.hash);
  setToken(token, source);
  if (token) {
    connect(source === 'shell' ? async () => (await resolveToken(shell(), '')).token : undefined);
    startAgentSync(route.view === 'agent');
  }
  const root = document.getElementById('root');
  if (root) {
    createRoot(root).render(
      <StrictMode>{route.view === 'agent' ? <AgentRoot /> : <App />}</StrictMode>,
    );
  }
}

void start();
