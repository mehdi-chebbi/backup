import { NavLink, useNavigate } from 'react-router-dom';
import { useAuth } from '@/contexts/auth';
import {
  LayoutDashboard,
  Users,
  RefreshCw,
  Globe,
  Settings,
  LogOut,
  Shield,
  Eye,
} from 'lucide-react';

const navItems = [
  { to: '/', icon: LayoutDashboard, label: 'Dashboard' },
  { to: '/users', icon: Users, label: 'Users' },
  { to: '/updates', icon: RefreshCw, label: 'Updates' },
  { to: '/dns', icon: Globe, label: 'DNS' },
  { to: '/settings', icon: Settings, label: 'Settings' },
];

export function Sidebar() {
  const { user, logout, isAdmin } = useAuth();
  const navigate = useNavigate();

  const handleLogout = async () => {
    await logout();
    navigate('/login');
  };

  return (
    <aside className="flex h-screen w-60 flex-col border-r bg-card">
      {/* Logo / Title */}
      <div className="flex h-16 items-center gap-2 border-b px-5">
        <Shield className="h-6 w-6 text-primary" />
        <span className="text-lg font-bold">NAS Backup</span>
      </div>

      {/* Navigation */}
      <nav className="flex-1 space-y-1 p-3">
        {navItems.map((item) => {
          // Hide Settings for non-admins
          if (item.to === '/settings' && !isAdmin) return null;
          if (item.to === '/updates' && !isAdmin) return null;

          return (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.to === '/'}
              className={({ isActive }) =>
                `flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors ${
                  isActive
                    ? 'bg-primary text-primary-foreground'
                    : 'text-muted-foreground hover:bg-accent hover:text-accent-foreground'
                }`
              }
            >
              <item.icon className="h-4 w-4" />
              {item.label}
            </NavLink>
          );
        })}
      </nav>

      {/* User info + Logout */}
      <div className="border-t p-4">
        <div className="flex items-center gap-2 mb-3">
          <div className="flex h-8 w-8 items-center justify-center rounded-full bg-primary text-primary-foreground text-xs font-bold">
            {user?.username?.charAt(0).toUpperCase()}
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-sm font-medium truncate">{user?.username}</p>
            <div className="flex items-center gap-1">
              {user?.role === 'admin' ? (
                <Shield className="h-3 w-3 text-primary" />
              ) : (
                <Eye className="h-3 w-3 text-muted-foreground" />
              )}
              <p className="text-xs text-muted-foreground capitalize">{user?.role}</p>
            </div>
          </div>
        </div>
        <button
          onClick={handleLogout}
          className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-sm text-muted-foreground hover:bg-accent hover:text-accent-foreground transition-colors"
        >
          <LogOut className="h-4 w-4" />
          Logout
        </button>
      </div>
    </aside>
  );
}
