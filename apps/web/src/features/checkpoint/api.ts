import {
  attemptAnswerResponseSchema,
  attemptResponseSchema,
  checkpointSectionResponseSchema,
  checkpointsResponseSchema,
  exerciseAnswerResponseSchema,
  exerciseResponseSchema,
  type AnswerInput,
  type AttemptResponse,
  type ExerciseResponse,
} from '@forward-pass/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import { BOOK_KEY, lessonKey } from '../lesson/api';
import { useActiveBook } from '../library/bookContext';

export const CHECKPOINTS_KEY = ['checkpoints'] as const;
const sectionKey = (bookId: string, section: string) => ['checkpoints', bookId, section] as const;
const attemptKey = (id: string) => ['attempt', id] as const;
const exerciseKey = (bookId: string, id: string) => ['exercise', bookId, id] as const;
const ME_KEY = ['me'] as const;

const enc = encodeURIComponent;

export function useCheckpoints() {
  const { activeBookId } = useActiveBook();
  return useQuery({
    queryKey: [...CHECKPOINTS_KEY, activeBookId] as const,
    queryFn: () =>
      api('/api/checkpoints', { bookId: activeBookId, schema: checkpointsResponseSchema }),
  });
}

export function useCheckpointSection(section: string) {
  const { activeBookId } = useActiveBook();
  return useQuery({
    queryKey: sectionKey(activeBookId, section),
    queryFn: () =>
      api(`/api/checkpoints/${enc(section)}`, {
        bookId: activeBookId,
        schema: checkpointSectionResponseSchema,
      }),
  });
}

export function useAttempt(id: string | null) {
  return useQuery({
    queryKey: attemptKey(id ?? ''),
    queryFn: () => api(`/api/attempts/${enc(id!)}`, { schema: attemptResponseSchema }),
    enabled: Boolean(id),
  });
}

/** Writes a fresh attempt into the cache; a finished one also refreshes every score that reads it. */
function useAttemptUpdate() {
  const { activeBookId } = useActiveBook();
  const queryClient = useQueryClient();
  return (state: AttemptResponse) => {
    queryClient.setQueryData(attemptKey(state.attempt.id), state);
    if (state.attempt.completedAt) {
      for (const key of [CHECKPOINTS_KEY, BOOK_KEY, ME_KEY, ['home'], ['progress'], ['duels']]) {
        void queryClient.invalidateQueries({ queryKey: key });
      }
    } else {
      void queryClient.invalidateQueries({
        queryKey: sectionKey(activeBookId, state.section.number),
      });
    }
  };
}

export function useStartAttempt(section: string) {
  const { activeBookId } = useActiveBook();
  const update = useAttemptUpdate();
  return useMutation({
    mutationFn: () =>
      api(`/api/checkpoints/${enc(section)}/attempts`, {
        method: 'POST',
        bookId: activeBookId,
        schema: attemptResponseSchema,
      }),
    onSuccess: update,
  });
}

export function useAttemptAnswer(id: string) {
  const update = useAttemptUpdate();
  return useMutation({
    mutationFn: (body: { questionId: string; answer: AnswerInput; usedHint: boolean }) =>
      api(`/api/attempts/${enc(id)}/answers`, {
        method: 'POST',
        body,
        schema: attemptAnswerResponseSchema,
      }),
    onSuccess: (response) => update(response.state),
  });
}

export function useAttemptHint(id: string) {
  const update = useAttemptUpdate();
  return useMutation({
    mutationFn: (questionId: string) =>
      api(`/api/attempts/${enc(id)}/questions/${enc(questionId)}/hint`, {
        method: 'POST',
        schema: attemptResponseSchema,
      }),
    onSuccess: update,
  });
}

export function useFinishAttempt(id: string) {
  const update = useAttemptUpdate();
  return useMutation({
    mutationFn: () =>
      api(`/api/attempts/${enc(id)}/finish`, { method: 'POST', schema: attemptResponseSchema }),
    onSuccess: update,
  });
}

// ---------------------------------------------------------------------------------------------
// Exercises

export function useExercise(id: string) {
  const { activeBookId } = useActiveBook();
  return useQuery({
    queryKey: exerciseKey(activeBookId, id),
    queryFn: () =>
      api(`/api/exercises/${enc(id)}`, {
        bookId: activeBookId,
        schema: exerciseResponseSchema,
      }),
  });
}

function useExerciseUpdate(id: string) {
  const { activeBookId } = useActiveBook();
  const queryClient = useQueryClient();
  return (state: ExerciseResponse) => {
    queryClient.setQueryData(exerciseKey(activeBookId, id), state);
    void queryClient.invalidateQueries({ queryKey: lessonKey(state.section.id, activeBookId) });
    void queryClient.invalidateQueries({ queryKey: ME_KEY });
  };
}

export function useExerciseAnswer(id: string) {
  const { activeBookId } = useActiveBook();
  const update = useExerciseUpdate(id);
  return useMutation({
    mutationFn: (answer: AnswerInput) =>
      api(`/api/exercises/${enc(id)}/answers`, {
        method: 'POST',
        body: { answer },
        bookId: activeBookId,
        schema: exerciseAnswerResponseSchema,
      }),
    onSuccess: (response) => update(response.state),
  });
}

export function useRevealSolution(id: string) {
  const { activeBookId } = useActiveBook();
  const update = useExerciseUpdate(id);
  return useMutation({
    mutationFn: () =>
      api(`/api/exercises/${enc(id)}/reveal`, {
        method: 'POST',
        bookId: activeBookId,
        schema: exerciseResponseSchema,
      }),
    onSuccess: update,
  });
}
