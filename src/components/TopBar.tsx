import React from 'react';

export type ActiveTab = 'search' | 'board' | 'history' | 'guide';

interface TopBarProps {
  activeTab: ActiveTab;
  onSelectTab: (tab: ActiveTab) => void;
  boardCount: number;
  onPrimaryAction: () => void;
  primaryActionLabel: string;
}

export const TopBar: React.FC<TopBarProps> = ({
  activeTab,
  onSelectTab,
  boardCount,
  onPrimaryAction,
  primaryActionLabel,
}) => {
  const navItems: Array<{ id: ActiveTab; label: string }> = [
    { id: 'search', label: '資料検索' },
    { id: 'board', label: `参考ボード (${boardCount})` },
    { id: 'history', label: '検索履歴' },
    { id: 'guide', label: '作画活用ガイド' },
  ];

  return (
    <header className="border-b border-zinc-200/70 dark:border-zinc-800/70 bg-[#F8F8F6]/95 dark:bg-[#0A0B0D]/95 backdrop-blur-sm">
      <div className="max-w-[1600px] mx-auto px-4 md:px-8 h-14 flex items-center justify-between gap-8">
        {/* Zone 1: Single-element Brand wordmark */}
        <button
          type="button"
          onClick={() => onSelectTab('search')}
          className="font-display text-base font-semibold tracking-tight text-zinc-900 dark:text-zinc-100 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 rounded-sm"
        >
          RefAtlas
        </button>

        {/* Zone 2: 4 clean single-line text nav links */}
        <nav className="hidden md:flex items-center gap-6 text-xs font-medium">
          {navItems.map((item) => {
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectTab(item.id)}
                className={`py-1.5 border-b transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
                  isActive
                    ? 'border-zinc-900 dark:border-zinc-100 text-zinc-950 dark:text-white'
                    : 'border-transparent text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100'
                }`}
              >
                <span className="tabular-nums">{item.label}</span>
              </button>
            );
          })}
        </nav>

        {/* Zone 3: 1 primary action */}
        <div className="flex items-center shrink-0">
          <button
            type="button"
            onClick={onPrimaryAction}
            className="px-3.5 py-1.5 text-xs font-medium rounded-md bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-zinc-200 text-white dark:text-zinc-950 transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
          >
            {primaryActionLabel}
          </button>
        </div>
      </div>

      {/* Mobile compact nav row */}
      <nav className="flex md:hidden items-center gap-4 px-4 pb-2.5 overflow-x-auto text-xs font-medium border-t border-zinc-200/50 dark:border-zinc-800/60 pt-2">
        {navItems.map((item) => {
          const isActive = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectTab(item.id)}
              className={`whitespace-nowrap shrink-0 pb-1 border-b-2 transition-colors ${
                isActive
                  ? 'border-blue-500 text-zinc-950 dark:text-white'
                  : 'border-transparent text-zinc-500 dark:text-zinc-400'
              }`}
            >
              <span className="tabular-nums">{item.label}</span>
            </button>
          );
        })}
      </nav>
    </header>
  );
};
