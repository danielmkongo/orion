import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import { LogOut, PanelLeftClose, PanelLeftOpen, Sun, Moon } from 'lucide-react';
import { authApi } from '@/api/auth';
import { useUIStore } from '@/store/ui.store';
import { useAuthStore } from '@/store/auth.store';
import { navFor, isActive } from './nav';

export function Sidebar() {
  const { sidebarCollapsed, toggleSidebar, menuOpen, setMenuOpen, theme, toggleTheme } = useUIStore();
  const { user, logout } = useAuthStore();
  const location = useLocation();
  const navigate = useNavigate();

  const signOut = () => {
    // Leave at once; the server is told in the background so the session cannot be reused.
    void authApi.logout().catch(() => {});
    logout();
    navigate('/login');
  };

  return (
    <>
      {menuOpen && <div className="side-shade" onClick={() => setMenuOpen(false)} />}
      <aside className={`side ${menuOpen ? 'is-open' : ''}`}>
        <nav className="no-scrollbar" aria-label="Main">
          {navFor(user).map(({ href, label, icon: Icon, group }) => {
            const active = isActive(location.pathname, href);
            return (
              <div key={href}>
                {group && <div className="side-group"><span>{group}</span></div>}
                <NavLink to={href} title={sidebarCollapsed ? label : undefined} className={`side-link ${active ? 'is-on' : ''}`} onClick={() => setMenuOpen(false)}>
                  <Icon size={16} strokeWidth={active ? 2.2 : 1.8} />
                  <span>{label}</span>
                </NavLink>
              </div>
            );
          })}
        </nav>

        <div className="side-foot">
          <div className="side-user" title={user?.email}>
            <b>{user?.name ?? 'Signed in'}</b>
            <small>{user?.email}</small>
          </div>
          <div className="side-tools">
            <button className="hide-sm" onClick={toggleSidebar} aria-label={sidebarCollapsed ? 'Widen the menu' : 'Narrow the menu'} title={sidebarCollapsed ? 'Widen the menu' : 'Narrow the menu'}>
              {sidebarCollapsed ? <PanelLeftOpen size={15} /> : <PanelLeftClose size={15} />}
            </button>
            <button onClick={toggleTheme} aria-label="Change theme" title={theme === 'light' ? 'Dark theme' : 'Light theme'}>
              {theme === 'light' ? <Moon size={15} /> : <Sun size={15} />}
            </button>
            <button onClick={signOut} aria-label="Sign out" title="Sign out"><LogOut size={15} /></button>
          </div>
        </div>
      </aside>
    </>
  );
}
