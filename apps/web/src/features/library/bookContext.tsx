import { useQueryClient } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useState, type ReactNode } from 'react';
import { api, getActiveBookId, setActiveBookId } from '../../api/client';

const BOOK_SCOPED_KEYS = [
  ['book'],
  ['lesson'],
  ['home'],
  ['progress'],
  ['checkpoints'],
  ['glossary'],
  ['search'],
] as const;

interface ActiveBookValue {
  activeBookId: string;
  setActiveBook: (bookId: string, options?: { touchOpened?: boolean }) => void;
}

const ActiveBookContext = createContext<ActiveBookValue | null>(null);

export function ActiveBookProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [activeBookId, setActiveBookState] = useState<string>(() => getActiveBookId());

  const setActiveBook = useCallback(
    (bookId: string, { touchOpened = true }: { touchOpened?: boolean } = {}) => {
      const next = bookId.trim();
      if (!next) return;
      setActiveBookId(next);
      setActiveBookState(next);

      for (const queryKey of BOOK_SCOPED_KEYS) {
        void queryClient.invalidateQueries({ queryKey: [...queryKey] });
      }

      if (touchOpened) {
        void api(`/api/books/${encodeURIComponent(next)}`, {
          method: 'PATCH',
          body: { touchOpened: true },
          bookId: next,
        }).catch(() => undefined);
      }
    },
    [queryClient],
  );

  return (
    <ActiveBookContext.Provider value={{ activeBookId, setActiveBook }}>
      {children}
    </ActiveBookContext.Provider>
  );
}

export function useActiveBook(): ActiveBookValue {
  const context = useContext(ActiveBookContext);
  if (!context) throw new Error('useActiveBook must be used inside ActiveBookProvider');
  return context;
}
