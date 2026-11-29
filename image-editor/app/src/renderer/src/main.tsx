import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './ui/App';
import { BatchApp } from './ui/batch/BatchApp';
import { api } from './lib/api';
import { installCrashCapture } from './lib/crash-capture';
import './styles/index.css';

installCrashCapture(api.crash.report);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {/* The Batch window loads the same page with ?window=batch (docs/02 §7.3). */}
    {new URLSearchParams(location.search).get('window') === 'batch' ? <BatchApp /> : <App />}
  </StrictMode>,
);
