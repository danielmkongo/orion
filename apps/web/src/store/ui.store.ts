import { create } from 'zustand';
import { persist } from 'zustand/middleware';

interface NotifPrefs {
  critical: boolean;
  offline: boolean;
  rules: boolean;
}

interface UIState {
  /** Desktop: icons only. */
  sidebarCollapsed: boolean;
  /** Phone: the menu is open. Not remembered. */
  menuOpen: boolean;
  setMenuOpen: (v: boolean) => void;
  theme: 'dark' | 'light';
  relativeTimestamps: boolean;
  animationsEnabled: boolean;
  timezone: string; // IANA timezone name, '' = browser auto
  notifPrefs: NotifPrefs;
  setSidebarCollapsed: (v: boolean) => void;
  toggleSidebar: () => void;
  setTheme: (t: 'dark' | 'light') => void;
  toggleTheme: () => void;
  setRelativeTimestamps: (v: boolean) => void;
  setAnimationsEnabled: (v: boolean) => void;
  setTimezone: (v: string) => void;
  setNotifPref: (key: keyof NotifPrefs, v: boolean) => void;
}

export const useUIStore = create<UIState>()(
  persist(
    (set, get) => ({
      sidebarCollapsed: false,
      menuOpen: false,
      setMenuOpen: (menuOpen) => set({ menuOpen }),
      theme: 'light',
      relativeTimestamps: true,
      animationsEnabled: true,
      timezone: '',
      notifPrefs: {
        critical: true,
        offline: true,
        rules: true,
      },

      setSidebarCollapsed: (v) => set({ sidebarCollapsed: v }),
      toggleSidebar: () => set(s => ({ sidebarCollapsed: !s.sidebarCollapsed })),

      setTheme: (theme) => {
        set({ theme });
        document.documentElement.classList.toggle('dark', theme === 'dark');
      },
      toggleTheme: () => {
        const next = get().theme === 'dark' ? 'light' : 'dark';
        get().setTheme(next);
      },

      setRelativeTimestamps: (v) => set({ relativeTimestamps: v }),
      setAnimationsEnabled: (v) => set({ animationsEnabled: v }),
      setTimezone: (v) => set({ timezone: v }),
      setNotifPref: (key, v) => set(s => ({ notifPrefs: { ...s.notifPrefs, [key]: v } })),
    }),
    {
      name: 'orion-ui',
      partialize: ({ menuOpen: _menuOpen, ...kept }) => kept,
      onRehydrateStorage: () => (state) => {
        if (state) {
          document.documentElement.classList.toggle('dark', state.theme === 'dark');
        }
      },
    }
  )
);
