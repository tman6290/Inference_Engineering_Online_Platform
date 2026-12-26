import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axeViolations, createFakeApi, renderRoute } from '../test/render';

let fakeApi: ReturnType<typeof createFakeApi>;

beforeEach(() => {
  fakeApi = createFakeApi();
  vi.stubGlobal('fetch', fakeApi.fetch);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe('add textbook wizard (/library/new)', () => {
  it('parses pasted markdown, allows editing outline and accent, and adds the book with no axe violations', async () => {
    const { router } = renderRoute('/library/new');
    await screen.findByRole('heading', { level: 1, name: 'Import a textbook' });
    expect(await axeViolations()).toEqual([]);

    fireEvent.click(screen.getByRole('tab', { name: 'Paste Markdown' }));
    fireEvent.change(screen.getByLabelText('Title (optional)'), {
      target: { value: 'Compiler Notes' },
    });
    fireEvent.change(screen.getByLabelText('Markdown content'), {
      target: {
        value: '# Chapter 1: Foundations\n\n## 1.1 Overview\nLexing turns text into tokens.',
      },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Extract outline' }));
    await screen.findByRole('heading', { level: 1, name: 'Review outline and style' });

    // Warnings and glossary count are visible.
    expect(screen.getByText('Parser notes')).toBeTruthy();
    expect(screen.getByText('1 glossary term')).toBeTruthy();

    // Pick Cobalt accent.
    const accents = within(screen.getByRole('radiogroup', { name: 'Accent color' }));
    const cobalt = accents.getByRole('radio', { name: 'Cobalt' });
    fireEvent.click(cobalt);
    expect(cobalt.getAttribute('aria-checked')).toBe('true');

    // Rename Chapter 1 and remove Chapter 2.
    const ch1Input = screen.getByLabelText('Chapter 1 title');
    fireEvent.change(ch1Input, { target: { value: 'Core Concepts' } });

    const removeButtons = screen.getAllByRole('button', { name: 'Remove' });
    fireEvent.click(removeButtons[1]!);
    expect(screen.getByRole('button', { name: 'Restore' })).toBeTruthy();

    expect(await axeViolations()).toEqual([]);

    // Submit and confirm navigation to /book with the newly created book active.
    fireEvent.click(screen.getByRole('button', { name: 'Add to Library' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/book'));

    const created = fakeApi.library.getBooks().find((item) => item.title === 'Compiler Notes');
    expect(created).toBeTruthy();
    expect(created?.accent).toBe('cobalt');
    expect(created?.chapterCount).toBe(1);
    expect(window.localStorage.getItem('fp:active-book')).toBe(created?.id);
  });
});

describe('on-demand gamification controls', () => {
  it('shows gamify button on a lesson without a digest and starts compilation', async () => {
    renderRoute('/book/2.1');
    await screen.findByRole('heading', { level: 1, name: 'Neural Networks' });
    const gamifyBtn = screen.getByRole('button', { name: 'Gamify this section' });
    expect(gamifyBtn).toBeTruthy();

    fireEvent.click(gamifyBtn);
    await screen.findByRole('status');
    expect(screen.getByText(/Compiling 1 of 1/)).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
  });

  it('shows Gamify chapter on chapters with un-gamified sections in /book', async () => {
    window.localStorage.setItem('fp:active-book', 'systems-notes');
    renderRoute('/book');
    await screen.findByRole('heading', { level: 2, name: 'Chapter 1 · Queues' });

    expect(screen.getByText('Gamified')).toBeTruthy();
    expect(screen.getAllByText('Text only').length).toBeGreaterThan(0);

    const gamifyButtons = screen.getAllByRole('button', { name: 'Gamify chapter' });
    expect(gamifyButtons.length).toBe(2);
    fireEvent.click(gamifyButtons[0]!);
    expect(await screen.findByText(/Compiling 1 of 3 sections/)).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
  });

  it('shows a graceful hint when LLM generation is not configured on /book', async () => {
    fakeApi.library.setLlmConfigured(false);
    window.localStorage.setItem('fp:active-book', 'systems-notes');
    renderRoute('/book');
    await screen.findByRole('heading', { level: 2, name: 'Chapter 1 · Queues' });

    expect(screen.queryByRole('button', { name: 'Gamify chapter' })).toBeNull();
    expect(
      screen.getAllByText(/Add an LLM API key on the server to generate study notes/).length,
    ).toBeGreaterThan(0);
    expect(await axeViolations()).toEqual([]);
  });
});
