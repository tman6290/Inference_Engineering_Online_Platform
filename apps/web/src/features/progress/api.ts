import {
  attemptResponseSchema,
  homeResponseSchema,
  progressPageSchema,
} from '@forward-pass/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import { useActiveBook } from '../library/bookContext';

export const HOME_KEY = ['home'] as const;
export const PROGRESS_KEY = ['progress'] as const;

export function useHome(bookId?: string) {
  const { activeBookId } = useActiveBook();
  const resolvedBookId = bookId ?? activeBookId;
  return useQuery({
    queryKey: [...HOME_KEY, resolvedBookId] as const,
    queryFn: () => api('/api/home', { schema: homeResponseSchema, bookId: resolvedBookId }),
  });
}

export function useProgress() {
  const { activeBookId } = useActiveBook();
  return useQuery({
    queryKey: [...PROGRESS_KEY, activeBookId] as const,
    queryFn: () => api('/api/progress', { schema: progressPageSchema, bookId: activeBookId }),
  });
}

/** Starts a recall attempt, or resumes the open one. */
export function useStartRecall() {
  const { activeBookId } = useActiveBook();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () =>
      api('/api/recall/attempts', {
        method: 'POST',
        bookId: activeBookId,
        schema: attemptResponseSchema,
      }),
    onSuccess: (state) => queryClient.setQueryData(['attempt', state.attempt.id], state),
  });
}
