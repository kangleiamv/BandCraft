import React from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App.jsx';
import { AuthProvider } from './context/AuthContext.jsx';
import { ToastProvider } from './context/ToastContext.jsx';
import { PlayerProvider } from './context/PlayerContext.jsx';
import './styles/theme.css';
import './styles/layout.css';
import './styles/pages.css';
import './styles/app-pages.css';
import './styles/social-pages.css';
import './styles/studio.css';
import './styles/studio-modals.css';
import './styles/studio-effects.css';
import './styles/studio-instruments.css';
import './styles/studio-addtrack.css';
import './styles/studio-trackbar.css';
import './styles/studio-vocaltune.css';
import './styles/studio-flayrtune.css';
import './styles/studio-advanced.css';
import './styles/studio-mobile.css';

createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <BrowserRouter>
      <ToastProvider>
        <AuthProvider>
          <PlayerProvider>
            <App />
          </PlayerProvider>
        </AuthProvider>
      </ToastProvider>
    </BrowserRouter>
  </React.StrictMode>,
);
