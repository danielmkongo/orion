import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Toaster } from 'react-hot-toast';
import App from './App';
import { useAuthStore } from './store/auth.store';
import { ErrorBoundary } from './components/ui/ErrorBoundary';
import './styles/globals.css';

// Register service worker for PWA
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

// One account's data must never be shown to the next person who signs in on this browser.
useAuthStore.subscribe((now, before) => {
  if (before.isAuthenticated && !now.isAuthenticated) queryClient.clear();
});

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <BrowserRouter>
          <App />
          <Toaster
            position="top-right"
            toastOptions={{
              duration: 4000,
              style: {
                background: 'hsl(var(--surface))',
                color: 'hsl(var(--fg))',
                border: '1px solid hsl(var(--border))',
                borderRadius: '0',
                fontSize: '13px',
                fontFamily: 'var(--font-sans)',
                boxShadow: '0 8px 32px rgba(0,0,0,0.25)',
                maxWidth: 380,
                padding: '12px 16px',
              },
              success: {
                style: {
                  borderLeft: '3px solid hsl(var(--good))',
                },
                iconTheme: { primary: 'hsl(var(--good))', secondary: 'hsl(var(--surface))' },
              },
              error: {
                duration: 6000,
                style: {
                  borderLeft: '3px solid hsl(var(--bad))',
                },
                iconTheme: { primary: 'hsl(var(--bad))', secondary: 'hsl(var(--surface))' },
              },
            }}
          />
        </BrowserRouter>
      </QueryClientProvider>
    </ErrorBoundary>
  </React.StrictMode>
);
