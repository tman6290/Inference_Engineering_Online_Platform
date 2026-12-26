import {
  bookResponseSchema,
  checkResultSchema,
  lessonResponseSchema,
  noteResponseSchema,
  progressResponseSchema,
  type AnswerInput,
  type Confidence,
  type LessonResponse,
  type ProgressResponse,
  type ReadingEventRequest,
} from '@forward-pass/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import { useActiveBook } from '../library/bookContext';

export const BOOK_KEY = ['book'] as const;
export const lessonKey = (id: string, bookId?: string) =>
  bookId ? (['lesson', bookId, id] as const) : (['lesson', id] as const);

export function useLesson(id: string) {
  const { activeBookId } = useActiveBook();
  return useQuery({
    queryKey: lessonKey(id, activeBookId),
    queryFn: () =>
      api(`/api/lessons/${encodeURIComponent(id)}`, {
        bookId: activeBookId,
        schema: lessonResponseSchema,
      }),
    refetchInterval: (query) => {
      const status = query.state.data?.activeJob?.status;
      return status === 'queued' || status === 'running' ? 2500 : false;
    },
  });
}

export function useBook(bookId?: string) {
  const { activeBookId } = useActiveBook();
  const resolvedBookId = bookId ?? activeBookId;
  return useQuery({
    queryKey: [...BOOK_KEY, resolvedBookId] as const,
    queryFn: () => api('/api/book', { schema: bookResponseSchema, bookId: resolvedBookId }),
  });
}

/** Folds new progress into the cached lesson, including its own row in the chapter outline. */
function applyProgress(lesson: LessonResponse, progress: ProgressResponse): LessonResponse {
  return {
    ...lesson,
    progress,
    chapter: lesson.chapter && {
      ...lesson.chapter,
      lessons: lesson.chapter.lessons.map((entry) =>
        entry.id === lesson.id ? { ...entry, readState: progress.readState } : entry,
      ),
    },
  };
}

function useProgressUpdate(id: string, bookId: string) {
  const queryClient = useQueryClient();
  return (progress: ProgressResponse) => {
    queryClient.setQueryData<LessonResponse>(lessonKey(id, bookId), (lesson) =>
      lesson ? applyProgress(lesson, progress) : lesson,
    );
    void queryClient.invalidateQueries({ queryKey: [...BOOK_KEY, bookId] });
  };
}

export function useReadingEvent(id: string) {
  const { activeBookId } = useActiveBook();
  const update = useProgressUpdate(id, activeBookId);
  return useMutation({
    mutationFn: (event: ReadingEventRequest) =>
      api(`/api/lessons/${encodeURIComponent(id)}/reading`, {
        method: 'POST',
        body: event,
        bookId: activeBookId,
        schema: progressResponseSchema,
      }),
    onSuccess: update,
  });
}

export function useConfidence(id: string) {
  const { activeBookId } = useActiveBook();
  const update = useProgressUpdate(id, activeBookId);
  return useMutation({
    mutationFn: (level: Confidence) =>
      api(`/api/sections/${encodeURIComponent(id)}/confidence`, {
        method: 'PUT',
        body: { level },
        bookId: activeBookId,
        schema: progressResponseSchema,
      }),
    onSuccess: update,
  });
}

export function useSaveNote(id: string) {
  const { activeBookId } = useActiveBook();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: string) =>
      api(`/api/lessons/${encodeURIComponent(id)}/note`, {
        method: 'PUT',
        body: { body },
        bookId: activeBookId,
        schema: noteResponseSchema,
      }),
    onSuccess: (note) =>
      queryClient.setQueryData<LessonResponse>(lessonKey(id, activeBookId), (lesson) =>
        lesson ? { ...lesson, note: note.body.trim() ? note : null } : lesson,
      ),
  });
}

export function useCheckAnswer(id: string) {
  const { activeBookId } = useActiveBook();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (answer: AnswerInput) =>
      api(`/api/lessons/${encodeURIComponent(id)}/check`, {
        method: 'POST',
        body: answer,
        bookId: activeBookId,
        schema: checkResultSchema,
      }),
    onSuccess: (result) =>
      queryClient.setQueryData<LessonResponse>(lessonKey(id, activeBookId), (lesson) =>
        lesson
          ? {
              ...lesson,
              check: {
                ...result,
                // Once accepted, a lesson stays accepted even if a later try misses.
                accepted: result.accepted || Boolean(lesson.check?.accepted),
              },
            }
          : lesson,
      ),
  });
}
