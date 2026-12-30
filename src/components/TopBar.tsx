import type { AuthUser } from '../types';

export type WorkspaceTab = 'map' | 'locations' | 'admin' | 'users';

interface TopBarProps {
  activeTab: WorkspaceTab;
  onTabChange: (tab: WorkspaceTab) => void;
  user: AuthUser;
  onLogout: () => void;
}

export function TopBar({ activeTab, onTabChange, user, onLogout }: TopBarProps) {
  const navItems: Array<{ id: WorkspaceTab; label: string }> = [
    { id: 'map', label: 'Karta' },
    { id: 'locations', label: 'Pregled lokacija' },
    {
      id: 'admin',
      label: user.role === 'admin' ? 'Sustav' : 'Sinkronizacija',
    },
    ...(user.role === 'admin' ? [{ id: 'users' as const, label: 'Korisnici' }] : []),
  ];

  return (
    <header className="flex items-center justify-between gap-8 px-6 h-14 bg-[#0F172A] border-b border-slate-400/15 shrink-0">
      {/* Zone 1: Single text element wordmark */}
      <button
        type="button"
        onClick={() => onTabChange('map')}
        className="font-display text-lg font-bold tracking-tight text-slate-100 whitespace-nowrap shrink-0 hover:text-amber-400 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 rounded"
      >
        HC Promet
      </button>

      {/* Zone 2: Clean single-line navigation links */}
      <nav aria-label="Glavna navigacija" className="flex items-center gap-6 overflow-x-auto">
        {navItems.map((item) => {
          const isActive = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onTabChange(item.id)}
              className={`relative py-4 text-sm font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 ${
                isActive
                  ? 'text-slate-100'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {item.label}
              {isActive && (
                <span className="absolute inset-x-0 bottom-0 h-0.5 bg-amber-500" />
              )}
            </button>
          );
        })}
      </nav>

      {/* Zone 3: 1 primary action */}
      <div className="flex items-center gap-3 shrink-0">
        <button
          type="button"
          onClick={onLogout}
          title={`Prijavljeni korisnik: ${user.displayName}`}
          className="px-4 py-1.5 text-xs font-medium text-slate-950 bg-amber-500 hover:bg-amber-400 rounded-md transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0F172A]"
        >
          Odjava · {user.displayName}
        </button>
      </div>
    </header>
  );
}
