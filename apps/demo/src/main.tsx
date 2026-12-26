import './reactTiming.ts';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import App from './App.tsx';
import './index.css';
import { LanguageProvider } from './intl/LanguageProvider.tsx';
import { loadPage } from './routes/pages.tsx';
import { ThemeModeProvider } from './theme/ThemeModeProvider.tsx';

await loadPage(window.location.pathname);
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <ThemeModeProvider>
        <LanguageProvider>
          <App />
        </LanguageProvider>
      </ThemeModeProvider>
    </BrowserRouter>
  </StrictMode>,
);
