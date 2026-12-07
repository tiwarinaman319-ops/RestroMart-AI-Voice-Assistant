import { useEffect, useRef, useState } from 'react';
import { CORRIDORS } from '../types/procurement';
import type { ActiveDrawer, AuthUser, CorridorId, UserRole } from '../types/procurement';

interface TopHeaderProps {
  view: 'assistant' | 'hub';
  activeDrawer: ActiveDrawer;
  corridor: CorridorId;
  mockToolsOn: boolean;
  architectActiveCount: number;
  traceCount: number;
  authUser: AuthUser | null;
  onBackClick: () => void;
  onToggleDrawer: (drawer: Exclude<ActiveDrawer, null>) => void;
  onSelectCorridor: (id: CorridorId) => void;
  onToggleMockTools: () => void;
  onOpenAuth: (mode: 'signin' | 'signup' | 'account', role?: UserRole) => void;
  onOpenVendors: () => void;
  onLogout: () => Promise<void>;
}

export function TopHeader({
  view,
  activeDrawer,
  corridor,
  mockToolsOn,
  architectActiveCount,
  traceCount,
  authUser,
  onBackClick,
  onToggleDrawer,
  onSelectCorridor,
  onToggleMockTools,
  onOpenAuth,
  onOpenVendors,
  onLogout,
}: TopHeaderProps) {
  const [corridorOpen, setCorridorOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const accountRef = useRef<HTMLDivElement>(null);

  const currentCorridor = CORRIDORS.find((c) => c.id === corridor) || CORRIDORS[0];

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setCorridorOpen(false);
      }
      if (accountRef.current && !accountRef.current.contains(e.target as Node)) {
        setAccountOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setCorridorOpen(false);
        setAccountOpen(false);
        setMobileMenuOpen(false);
      }
    };
    if (corridorOpen || accountOpen || mobileMenuOpen) {
      document.addEventListener('mousedown', onDocClick);
      document.addEventListener('keydown', onKeyDown);
    }
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [corridorOpen, accountOpen, mobileMenuOpen]);

  const initials = authUser
    ? authUser.fullName
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((p) => p[0]?.toUpperCase() ?? '')
        .join('') || 'RM'
    : '';

  const btnStyle =
    'items-center gap-1 px-2 py-1 rounded-[8px] text-light-on-surface dark:text-dark-on-surface hover:bg-light-surface-container dark:hover:bg-dark-surface-container transition-colors duration-120 ease-out whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent';
  const btnBase = `inline-flex ${btnStyle}`;
  const activeBg = 'bg-light-surface-container dark:bg-dark-surface-container';

  return (
    <>
    <header className="h-14 bg-light-surface dark:bg-dark-surface border-b border-light-outline-variant dark:border-dark-outline-variant px-3 sm:px-4 lg:px-6 flex items-center justify-between gap-2 sm:gap-4 shrink-0 relative z-30">
      {/* Left Navigation & Tools */}
      <div className="flex items-center gap-1.5 sm:gap-2 min-w-0 shrink-0">
        <button
          type="button"
          onClick={() => setMobileMenuOpen(true)}
          className={btnBase}
          aria-label="Open navigation sidebar"
          aria-expanded={mobileMenuOpen}
          title="Open menu & tools sidebar"
        >
          <span className="material-symbols-outlined text-[20px]" aria-hidden="true">
            menu
          </span>
        </button>

        <button
          type="button"
          onClick={onBackClick}
          className={btnBase}
          title={view === 'assistant' ? 'Open Procurement Hub' : 'Return to Voice Assistant'}
        >
          <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
            {view === 'assistant' ? 'chevron_left' : 'graphic_eq'}
          </span>
          <span className="font-label text-label-lg">
            {view === 'assistant' ? 'Back' : 'Voice AI'}
          </span>
        </button>

        <span
          className="hidden lg:inline-block h-4 w-px bg-light-outline-variant dark:bg-dark-outline-variant shrink-0"
          aria-hidden="true"
        />

        <button
          type="button"
          onClick={() => onToggleDrawer('history')}
          className={`hidden lg:inline-flex ${btnStyle} ${activeDrawer === 'history' ? activeBg : ''}`}
          aria-expanded={activeDrawer === 'history'}
        >
          <span className="material-symbols-outlined text-[16px]" aria-hidden="true">
            history
          </span>
          <span className="font-label text-label-lg">History</span>
        </button>

        <button
          type="button"
          onClick={() => onToggleDrawer('debugger')}
          className={`hidden lg:inline-flex ${btnStyle} ${activeDrawer === 'debugger' ? activeBg : ''}`}
          aria-expanded={activeDrawer === 'debugger'}
        >
          <span className="material-symbols-outlined text-[16px]" aria-hidden="true">
            bug_report
          </span>
          <span className="font-label text-label-lg">Debugger</span>
          {traceCount > 2 && (
            <span className="font-mono text-[11px] text-light-outline dark:text-dark-outline tabular-nums">
              {traceCount}
            </span>
          )}
        </button>
      </div>

      {/* Center Agent Identity & Environment */}
      <div className="flex items-center gap-2 sm:gap-4 min-w-0 shrink" ref={dropdownRef}>
        <span className="font-headline text-title-sm text-light-on-surface dark:text-dark-on-surface whitespace-nowrap truncate">
          RestroMart AI
        </span>
        <div className="relative hidden md:block">
          <button
            type="button"
            onClick={() => setCorridorOpen((v) => !v)}
            aria-expanded={corridorOpen}
            aria-haspopup="listbox"
            className="inline-flex items-center gap-1.5 px-2 py-1 rounded-[8px] hover:bg-light-surface-container dark:hover:bg-dark-surface-container transition-colors duration-120 ease-out whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            <span
              className="w-2.5 h-2.5 rounded-full border-2 border-status-online inline-block shrink-0"
              aria-hidden="true"
            />
            <span className="font-label text-label-lg text-light-on-surface dark:text-dark-on-surface">
              {currentCorridor.label}
            </span>
            <span
              className="material-symbols-outlined text-[16px] text-light-outline dark:text-dark-outline"
              aria-hidden="true"
            >
              expand_more
            </span>
          </button>

          {corridorOpen && (
            <div
              role="listbox"
              aria-label="Active procurement corridor"
              className="absolute left-1/2 -translate-x-1/2 top-11 w-72 rounded-md bg-light-surface-container-lowest dark:bg-dark-surface-container-low border border-light-outline-variant dark:border-dark-outline-variant shadow-sm py-1.5 z-40"
            >
              {CORRIDORS.map((c) => {
                const selected = c.id === corridor;
                return (
                  <button
                    key={c.id}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    onClick={() => {
                      onSelectCorridor(c.id);
                      setCorridorOpen(false);
                    }}
                    className={`w-full text-left px-3.5 py-2 transition-colors cursor-pointer ${
                      selected
                        ? 'bg-light-surface-container dark:bg-dark-surface-container'
                        : 'hover:bg-light-surface-container-low dark:hover:bg-dark-surface-container'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-label text-label-lg text-light-on-surface dark:text-dark-on-surface">
                        {c.label}
                      </span>
                      <span className="font-mono text-[11px] text-light-outline dark:text-dark-outline tabular-nums">
                        {c.radiusLabel}
                      </span>
                    </div>
                    <p className="font-body text-[12px] text-light-on-surface-variant dark:text-dark-on-surface-variant mt-0.5">
                      {c.fullName}
                    </p>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Right Agent Controls */}
      <div className="flex items-center gap-1 sm:gap-2 shrink-0">
        <button
          type="button"
          onClick={() => onToggleDrawer('voice')}
          className={`hidden xl:inline-flex ${btnStyle} ${activeDrawer === 'voice' ? activeBg : ''}`}
          aria-expanded={activeDrawer === 'voice'}
        >
          <span className="material-symbols-outlined text-[16px]" aria-hidden="true">
            grid_view
          </span>
          <span className="font-label text-label-lg">Voice settings</span>
        </button>

        <button
          type="button"
          onClick={() => onToggleDrawer('vars')}
          className={`hidden xl:inline-flex ${btnStyle} ${activeDrawer === 'vars' ? activeBg : ''}`}
          aria-expanded={activeDrawer === 'vars'}
        >
          <span className="font-mono text-mono-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
            {'{}'}
          </span>
          <span className="font-label text-label-lg">Vars</span>
        </button>

        <button
          type="button"
          onClick={onToggleMockTools}
          aria-pressed={mockToolsOn}
          className={`hidden xl:inline-flex ${btnStyle}`}
          title="Toggle deterministic sandbox scenarios for tool calls"
        >
          <span className="material-symbols-outlined text-[16px]" aria-hidden="true">
            build
          </span>
          <span className="font-label text-label-lg">Mock tools</span>
          <span
            className={`px-1.5 py-0.5 rounded-[6px] font-label text-label-sm transition-colors ${
              mockToolsOn
                ? 'bg-accent/15 text-accent dark:bg-dark-primary/20 dark:text-dark-primary'
                : 'bg-light-surface-container dark:bg-dark-surface-container text-light-on-surface-variant dark:text-dark-on-surface-variant'
            }`}
          >
            {mockToolsOn ? 'On' : 'Off'}
          </span>
        </button>

        <button
          type="button"
          onClick={() => onToggleDrawer('architect')}
          className={`hidden lg:inline-flex ${btnStyle} ${activeDrawer === 'architect' ? activeBg : ''}`}
          aria-expanded={activeDrawer === 'architect'}
          title={`Architect Mode: ${architectActiveCount}/6 safe-write confirmation gates active`}
        >
          <span
            className="material-symbols-outlined material-symbols-filled text-[16px] text-architect-blue"
            aria-hidden="true"
          >
            near_me
          </span>
          <span className="font-label text-label-lg">Architect</span>
        </button>

        <span
          className="hidden lg:inline-block h-4 w-px bg-light-outline-variant dark:bg-dark-outline-variant shrink-0 mx-0.5"
          aria-hidden="true"
        />

        {!authUser ? (
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => onOpenAuth('signin')}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[8px] border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-lowest dark:bg-dark-surface-container-low text-light-on-surface dark:text-dark-on-surface hover:bg-light-surface-container dark:hover:bg-dark-surface-container transition-colors duration-120 ease-out whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
              <span className="material-symbols-outlined text-[15px]" aria-hidden="true">
                login
              </span>
              <span className="font-label text-label-lg">Sign in</span>
            </button>
            <button
              type="button"
              onClick={() => onOpenAuth('signup')}
              className="hidden xl:inline-flex items-center gap-1 px-2.5 py-1 rounded-[8px] bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary hover:opacity-90 transition-opacity whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
              <span className="font-label text-label-lg">Sign up</span>
            </button>
          </div>
        ) : (
          <div className="relative" ref={accountRef}>
            <button
              type="button"
              onClick={() => setAccountOpen((v) => !v)}
              aria-expanded={accountOpen}
              aria-haspopup="menu"
              title={`${authUser.fullName} · ${authUser.businessName}`}
              className={`inline-flex items-center gap-1.5 pl-1 pr-2 py-1 rounded-[8px] border border-light-outline-variant dark:border-dark-outline-variant transition-colors duration-120 ease-out whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                accountOpen
                  ? 'bg-light-surface-container dark:bg-dark-surface-container'
                  : 'bg-light-surface-container-lowest dark:bg-dark-surface-container-low hover:bg-light-surface-container dark:hover:bg-dark-surface-container'
              }`}
            >
              {authUser.avatarUrl ? (
                <img
                  src={authUser.avatarUrl}
                  alt={authUser.fullName}
                  referrerPolicy="no-referrer"
                  className="w-6 h-6 rounded-[6px] object-cover shrink-0"
                />
              ) : (
                <span className="w-6 h-6 rounded-[6px] bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary font-label text-[11px] font-semibold inline-flex items-center justify-center shrink-0">
                  {initials}
                </span>
              )}
              <span className="hidden xl:inline font-label text-label-lg text-light-on-surface dark:text-dark-on-surface max-w-[108px] truncate">
                {authUser.fullName.split(/\s+/)[0]}
              </span>
              <span
                className="material-symbols-outlined text-[15px] text-light-outline dark:text-dark-outline"
                aria-hidden="true"
              >
                expand_more
              </span>
            </button>

            {accountOpen && (
              <div
                role="menu"
                aria-label="Account options"
                className="absolute right-0 top-11 w-68 rounded-[10px] bg-light-surface-container-lowest dark:bg-dark-surface-container-low border border-light-outline-variant dark:border-dark-outline-variant shadow-sm py-1.5 z-40"
              >
                <div className="px-3.5 py-2.5 border-b border-light-outline-variant dark:border-dark-outline-variant">
                  <div className="flex items-center justify-between gap-2">
                    <p className="font-title text-body-sm font-medium text-light-on-surface dark:text-dark-on-surface truncate">
                      {authUser.fullName}
                    </p>
                    <span className="px-1.5 py-0.5 rounded-[4px] bg-light-surface-container dark:bg-dark-surface-container font-mono text-[10px] uppercase tracking-wider text-light-on-surface-variant dark:text-dark-on-surface-variant shrink-0">
                      {authUser.role === 'SUPPLIER' ? 'Vendor' : 'Buyer'}
                    </span>
                  </div>
                  <p className="font-body text-[12px] text-light-on-surface-variant dark:text-dark-on-surface-variant truncate mt-0.5">
                    {authUser.email}
                  </p>
                  <p className="font-mono text-[11px] text-light-outline dark:text-dark-outline truncate mt-1">
                    {authUser.businessName} · {authUser.accountCode}
                  </p>
                </div>

                <div className="py-1">
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setAccountOpen(false);
                      onOpenAuth('account');
                    }}
                    className="w-full text-left px-3.5 py-2 flex items-center gap-2.5 font-label text-label-lg text-light-on-surface dark:text-dark-on-surface hover:bg-light-surface-container dark:hover:bg-dark-surface-container transition-colors cursor-pointer"
                  >
                    <span className="material-symbols-outlined text-[17px] text-light-on-surface-variant dark:text-dark-on-surface-variant" aria-hidden="true">
                      manage_accounts
                    </span>
                    Account &amp; security
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setAccountOpen(false);
                      onOpenVendors();
                    }}
                    className="w-full text-left px-3.5 py-2 flex items-center gap-2.5 font-label text-label-lg text-light-on-surface dark:text-dark-on-surface hover:bg-light-surface-container dark:hover:bg-dark-surface-container transition-colors cursor-pointer"
                  >
                    <span className="material-symbols-outlined text-[17px] text-light-on-surface-variant dark:text-dark-on-surface-variant" aria-hidden="true">
                      storefront
                    </span>
                    {authUser.role === 'SUPPLIER' ? 'My storefront & vendors' : 'Vendors directory'}
                  </button>
                </div>

                <div className="border-t border-light-outline-variant dark:border-dark-outline-variant pt-1">
                  <button
                    type="button"
                    role="menuitem"
                    disabled={signingOut}
                    onClick={async () => {
                      setSigningOut(true);
                      try {
                        await onLogout();
                        setAccountOpen(false);
                      } finally {
                        setSigningOut(false);
                      }
                    }}
                    className="w-full text-left px-3.5 py-2 flex items-center gap-2.5 font-label text-label-lg text-red-700 dark:text-red-400 hover:bg-light-surface-container dark:hover:bg-dark-surface-container transition-colors disabled:opacity-50 cursor-pointer"
                  >
                    <span className="material-symbols-outlined text-[17px]" aria-hidden="true">
                      logout
                    </span>
                    {signingOut ? 'Signing out…' : 'Sign out'}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </header>

    {/* Responsive Side Toggle Sidebar (Desktop & Mobile) */}
    {mobileMenuOpen && (
      <div className="fixed inset-0 z-50 flex">
        <div
          className="fixed inset-0 bg-black/40 backdrop-blur-[1px]"
          onClick={() => setMobileMenuOpen(false)}
          aria-hidden="true"
        />
        <aside
          aria-label="Mobile navigation sidebar"
          className="relative w-72 max-w-[85vw] h-full bg-light-surface dark:bg-dark-surface border-r border-light-outline-variant dark:border-dark-outline-variant shadow-lg flex flex-col overflow-y-auto z-10"
        >
          <div className="h-14 px-4 border-b border-light-outline-variant dark:border-dark-outline-variant flex items-center justify-between shrink-0">
            <span className="font-headline text-title-sm text-light-on-surface dark:text-dark-on-surface">
              RestroMart AI
            </span>
            <button
              type="button"
              onClick={() => setMobileMenuOpen(false)}
              className="p-1.5 rounded-[8px] text-light-on-surface-variant dark:text-dark-on-surface-variant hover:bg-light-surface-container dark:hover:bg-dark-surface-container cursor-pointer"
              aria-label="Close menu"
            >
              <span className="material-symbols-outlined text-[20px]" aria-hidden="true">
                close
              </span>
            </button>
          </div>

          <div className="p-3 space-y-4 flex-1">
            {/* Primary View Switch */}
            <div className="space-y-1">
              <p className="px-2.5 text-[11px] font-mono uppercase tracking-wider text-light-outline dark:text-dark-outline">
                Workspace
              </p>
              <button
                type="button"
                onClick={() => {
                  onBackClick();
                  setMobileMenuOpen(false);
                }}
                className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-[8px] text-left font-label text-label-lg text-light-on-surface dark:text-dark-on-surface hover:bg-light-surface-container dark:hover:bg-dark-surface-container cursor-pointer"
              >
                <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                  {view === 'assistant' ? 'dashboard' : 'graphic_eq'}
                </span>
                {view === 'assistant' ? 'Procurement Hub' : 'Voice Assistant'}
              </button>
            </div>

            {/* Active Corridor */}
            <div className="space-y-1">
              <p className="px-2.5 text-[11px] font-mono uppercase tracking-wider text-light-outline dark:text-dark-outline">
                Corridor
              </p>
              <div className="space-y-1">
                {CORRIDORS.map((c) => {
                  const selected = c.id === corridor;
                  return (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => {
                        onSelectCorridor(c.id);
                        setMobileMenuOpen(false);
                      }}
                      className={`w-full text-left px-2.5 py-2 rounded-[8px] transition-colors cursor-pointer ${
                        selected
                          ? 'bg-light-surface-container dark:bg-dark-surface-container'
                          : 'hover:bg-light-surface-container-low dark:hover:bg-dark-surface-container'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 font-label text-label-lg text-light-on-surface dark:text-dark-on-surface">
                          <span
                            className={`w-2 h-2 rounded-full border-2 ${
                              selected
                                ? 'border-status-online bg-status-online'
                                : 'border-light-outline dark:border-dark-outline'
                            }`}
                            aria-hidden="true"
                          />
                          {c.label}
                        </span>
                        <span className="font-mono text-[11px] text-light-outline dark:text-dark-outline">
                          {c.radiusLabel}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Upper Tools & Controls */}
            <div className="space-y-1">
              <p className="px-2.5 text-[11px] font-mono uppercase tracking-wider text-light-outline dark:text-dark-outline">
                Controls &amp; Tools
              </p>

              <button
                type="button"
                onClick={() => {
                  onToggleDrawer('history');
                  setMobileMenuOpen(false);
                }}
                className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-[8px] text-left font-label text-label-lg text-light-on-surface dark:text-dark-on-surface hover:bg-light-surface-container dark:hover:bg-dark-surface-container cursor-pointer ${
                  activeDrawer === 'history' ? activeBg : ''
                }`}
              >
                <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                  history
                </span>
                History
              </button>

              <button
                type="button"
                onClick={() => {
                  onToggleDrawer('debugger');
                  setMobileMenuOpen(false);
                }}
                className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-[8px] text-left font-label text-label-lg text-light-on-surface dark:text-dark-on-surface hover:bg-light-surface-container dark:hover:bg-dark-surface-container cursor-pointer ${
                  activeDrawer === 'debugger' ? activeBg : ''
                }`}
              >
                <span className="inline-flex items-center gap-2.5">
                  <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                    bug_report
                  </span>
                  Debugger
                </span>
                {traceCount > 2 && (
                  <span className="font-mono text-[11px] text-light-outline dark:text-dark-outline tabular-nums">
                    {traceCount}
                  </span>
                )}
              </button>

              <button
                type="button"
                onClick={() => {
                  onToggleDrawer('voice');
                  setMobileMenuOpen(false);
                }}
                className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-[8px] text-left font-label text-label-lg text-light-on-surface dark:text-dark-on-surface hover:bg-light-surface-container dark:hover:bg-dark-surface-container cursor-pointer ${
                  activeDrawer === 'voice' ? activeBg : ''
                }`}
              >
                <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                  grid_view
                </span>
                Voice settings
              </button>

              <button
                type="button"
                onClick={() => {
                  onToggleDrawer('vars');
                  setMobileMenuOpen(false);
                }}
                className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-[8px] text-left font-label text-label-lg text-light-on-surface dark:text-dark-on-surface hover:bg-light-surface-container dark:hover:bg-dark-surface-container cursor-pointer ${
                  activeDrawer === 'vars' ? activeBg : ''
                }`}
              >
                <span className="font-mono text-mono-sm text-light-on-surface-variant dark:text-dark-on-surface-variant w-[18px] text-center">
                  {'{}'}
                </span>
                Vars
              </button>

              <button
                type="button"
                onClick={() => {
                  onToggleMockTools();
                }}
                aria-pressed={mockToolsOn}
                className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-[8px] text-left font-label text-label-lg text-light-on-surface dark:text-dark-on-surface hover:bg-light-surface-container dark:hover:bg-dark-surface-container cursor-pointer"
              >
                <span className="inline-flex items-center gap-2.5">
                  <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                    build
                  </span>
                  Mock tools
                </span>
                <span
                  className={`px-1.5 py-0.5 rounded-[6px] font-label text-label-sm ${
                    mockToolsOn
                      ? 'bg-accent/15 text-accent dark:bg-dark-primary/20 dark:text-dark-primary'
                      : 'bg-light-surface-container dark:bg-dark-surface-container text-light-on-surface-variant dark:text-dark-on-surface-variant'
                  }`}
                >
                  {mockToolsOn ? 'On' : 'Off'}
                </span>
              </button>

              <button
                type="button"
                onClick={() => {
                  onToggleDrawer('architect');
                  setMobileMenuOpen(false);
                }}
                className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-[8px] text-left font-label text-label-lg text-light-on-surface dark:text-dark-on-surface hover:bg-light-surface-container dark:hover:bg-dark-surface-container cursor-pointer ${
                  activeDrawer === 'architect' ? activeBg : ''
                }`}
              >
                <span className="inline-flex items-center gap-2.5">
                  <span
                    className="material-symbols-outlined material-symbols-filled text-[18px] text-architect-blue"
                    aria-hidden="true"
                  >
                    near_me
                  </span>
                  Architect
                </span>
                <span className="font-mono text-[11px] text-light-outline dark:text-dark-outline tabular-nums">
                  {architectActiveCount}/6
                </span>
              </button>
            </div>

            {/* Account Section on Mobile */}
            <div className="space-y-1 pt-2 border-t border-light-outline-variant dark:border-dark-outline-variant">
              <p className="px-2.5 text-[11px] font-mono uppercase tracking-wider text-light-outline dark:text-dark-outline">
                Account
              </p>
              {!authUser ? (
                <div className="flex flex-col gap-1.5 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setMobileMenuOpen(false);
                      onOpenAuth('signin');
                    }}
                    className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-[8px] border border-light-outline-variant dark:border-dark-outline-variant font-label text-label-lg text-light-on-surface dark:text-dark-on-surface hover:bg-light-surface-container dark:hover:bg-dark-surface-container cursor-pointer"
                  >
                    <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                      login
                    </span>
                    Sign in
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMobileMenuOpen(false);
                      onOpenAuth('signup');
                    }}
                    className="w-full flex items-center justify-center gap-2 px-2.5 py-2 rounded-[8px] bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary font-label text-label-lg cursor-pointer"
                  >
                    Sign up
                  </button>
                </div>
              ) : (
                <div className="space-y-1">
                  <div className="px-2.5 py-1.5">
                    <p className="font-title text-body-sm font-medium text-light-on-surface dark:text-dark-on-surface truncate">
                      {authUser.fullName}
                    </p>
                    <p className="font-mono text-[11px] text-light-outline dark:text-dark-outline truncate">
                      {authUser.businessName} · {authUser.accountCode}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setMobileMenuOpen(false);
                      onOpenAuth('account');
                    }}
                    className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-[8px] font-label text-label-lg text-light-on-surface dark:text-dark-on-surface hover:bg-light-surface-container dark:hover:bg-dark-surface-container cursor-pointer"
                  >
                    <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                      manage_accounts
                    </span>
                    Account &amp; security
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMobileMenuOpen(false);
                      onOpenVendors();
                    }}
                    className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-[8px] font-label text-label-lg text-light-on-surface dark:text-dark-on-surface hover:bg-light-surface-container dark:hover:bg-dark-surface-container cursor-pointer"
                  >
                    <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                      storefront
                    </span>
                    {authUser.role === 'SUPPLIER' ? 'My storefront & vendors' : 'Vendors directory'}
                  </button>
                  <button
                    type="button"
                    disabled={signingOut}
                    onClick={async () => {
                      setSigningOut(true);
                      try {
                        await onLogout();
                        setMobileMenuOpen(false);
                      } finally {
                        setSigningOut(false);
                      }
                    }}
                    className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-[8px] font-label text-label-lg text-red-700 dark:text-red-400 hover:bg-light-surface-container dark:hover:bg-dark-surface-container disabled:opacity-50 cursor-pointer"
                  >
                    <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                      logout
                    </span>
                    {signingOut ? 'Signing out…' : 'Sign out'}
                  </button>
                </div>
              )}
            </div>
          </div>
        </aside>
      </div>
    )}
    </>
  );
}
