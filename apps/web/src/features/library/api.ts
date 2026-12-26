import {
  generationJobSchema,
  libraryBookSchema,
  libraryResponseSchema,
  parsedBookDraftSchema,
  type CreateBookRequest,
  type GenerateRequest,
  type GenerationJob,
  type ParseMarkdownRequest,
  type UpdateBookRequest,
} from '@forward-pass/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { api, apiUpload } from '../../api/client';
import { BOOK_KEY } from '../lesson/api';

export const LIBRARY_KEY = ['library'] as const;
export const bookJobsKey = (bookId: string) => ['book-jobs', bookId] as const;

const bookJobsResponseSchema = z.object({
  jobs: z.array(generationJobSchema),
});

export function isJobActive(job: GenerationJob | null | undefined): boolean {
  return job?.status === 'queued' || job?.status === 'running';
}

export function useLibrary() {
  return useQuery({
    queryKey: LIBRARY_KEY,
    queryFn: () => api('/api/library', { schema: libraryResponseSchema }),
    refetchInterval: (query) => {
      const books = query.state.data?.books ?? [];
      return books.some((book) => isJobActive(book.activeJob)) ? 3000 : false;
    },
  });
}

export function useParsePdf() {
  return useMutation({
    mutationFn: (file: File) =>
      apiUpload('/api/books/parse', {
        method: 'POST',
        body: file,
        headers: {
          'content-type': 'application/pdf',
          'x-file-name': encodeURIComponent(file.name),
        },
        schema: parsedBookDraftSchema,
      }),
  });
}

export function useParseEpub() {
  return useMutation({
    mutationFn: (file: File) =>
      apiUpload('/api/books/parse', {
        method: 'POST',
        body: file,
        headers: {
          'content-type': 'application/epub+zip',
          'x-file-name': encodeURIComponent(file.name),
        },
        schema: parsedBookDraftSchema,
      }),
  });
}

export function useParseMarkdown() {
  return useMutation({
    mutationFn: (payload: ParseMarkdownRequest) =>
      api('/api/books/parse', {
        method: 'POST',
        body: payload,
        schema: parsedBookDraftSchema,
      }),
  });
}

export function useCreateBook() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: CreateBookRequest) =>
      api('/api/books', {
        method: 'POST',
        body: payload,
        schema: libraryBookSchema,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: LIBRARY_KEY });
    },
  });
}

export function useUpdateBook(bookId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: UpdateBookRequest) =>
      api(`/api/books/${encodeURIComponent(bookId)}`, {
        method: 'PATCH',
        body: payload,
        bookId,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: LIBRARY_KEY });
      void queryClient.invalidateQueries({ queryKey: BOOK_KEY });
    },
  });
}

export function useDeleteBook() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (bookId: string) =>
      api(`/api/books/${encodeURIComponent(bookId)}`, {
        method: 'DELETE',
        bookId,
      }),
    onSuccess: (_data, deletedId) => {
      queryClient.removeQueries({ queryKey: [...BOOK_KEY, deletedId] });
      queryClient.removeQueries({ queryKey: ['lesson', deletedId] });
      queryClient.removeQueries({ queryKey: ['home', deletedId] });
      queryClient.removeQueries({ queryKey: ['progress', deletedId] });
      queryClient.removeQueries({ queryKey: ['checkpoints', deletedId] });
      queryClient.removeQueries({ queryKey: ['glossary', deletedId] });
      queryClient.removeQueries({ queryKey: ['search', deletedId] });
      queryClient.removeQueries({ queryKey: bookJobsKey(deletedId) });
      void queryClient.invalidateQueries({ queryKey: LIBRARY_KEY });
      void queryClient.invalidateQueries({ queryKey: BOOK_KEY });
    },
  });
}

export function useGenerateContent(bookId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: GenerateRequest) =>
      api(`/api/books/${encodeURIComponent(bookId)}/generate`, {
        method: 'POST',
        body: payload,
        bookId,
        schema: generationJobSchema,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: LIBRARY_KEY });
      void queryClient.invalidateQueries({ queryKey: BOOK_KEY });
      void queryClient.invalidateQueries({ queryKey: ['lesson'] });
      void queryClient.invalidateQueries({ queryKey: ['checkpoints'] });
      void queryClient.invalidateQueries({ queryKey: ['home'] });
      void queryClient.invalidateQueries({ queryKey: bookJobsKey(bookId) });
    },
  });
}

export function useBookJobs(bookId: string, enabled = true) {
  return useQuery({
    queryKey: bookJobsKey(bookId),
    enabled: Boolean(bookId) && enabled,
    queryFn: () =>
      api(`/api/books/${encodeURIComponent(bookId)}/jobs`, {
        bookId,
        schema: bookJobsResponseSchema,
      }),
    refetchInterval: (query) => {
      const jobs = query.state.data?.jobs ?? [];
      return jobs.some((job) => isJobActive(job)) ? 2500 : false;
    },
  });
}
