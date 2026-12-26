import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axeViolations, createFakeApi, renderRoute } from '../test/render';

beforeEach(() => {
  vi.stubGlobal('fetch', createFakeApi().fetch);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe('home page (PS5 Welcome Hub & book launcher)', () => {
  it('defaults to the Welcome hub with zero book notes, chapters, or questions exposed and no axe violations', async () => {
    renderRoute('/');
    await screen.findByRole('heading', { level: 1, name: 'Welcome hub' });

    const shelf = within(screen.getByRole('region', { name: 'Book library shelf' }));
    const welcomeTile = shelf.getByRole('button', { name: 'Welcome' });
    const coreTile = shelf.getByRole('button', { name: 'Open Inference Engineering' });
    const secondTile = shelf.getByRole('button', { name: 'Open Systems Performance Notes' });
    expect(welcomeTile.getAttribute('aria-pressed')).toBe('true');
    expect(coreTile.getAttribute('data-focused')).toBe('false');
    expect(secondTile.getAttribute('data-focused')).toBe('false');
    expect(shelf.getByRole('link', { name: 'Add textbook' }).getAttribute('href')).toBe(
      '/library/new',
    );

    // Inference Engineering tile uses the official green circuit-board cover art.
    const coverImg = coreTile.querySelector('img');
    expect(coverImg?.getAttribute('src')).toBe('/covers/inference-engineering.jpg');

    // Welcome hub widgets render cleanly.
    const uptimeWidget = within(screen.getByRole('region', { name: 'Study uptime' }));
    expect(uptimeWidget.getByText('4 days')).toBeTruthy();
    expect(uptimeWidget.getByText(/3h 40m this week/)).toBeTruthy();

    const libraryWidget = within(screen.getByRole('region', { name: 'Library overview' }));
    expect(libraryWidget.getByText('2 books')).toBeTruthy();
    expect(libraryWidget.getByText('16 sections decoded')).toBeTruthy();

    const milestonesWidget = within(screen.getByRole('region', { name: 'Milestones' }));
    expect(milestonesWidget.getByText('Books')).toBeTruthy();
    expect(milestonesWidget.getByText('Decoded')).toBeTruthy();
    expect(milestonesWidget.getByText('Gamified')).toBeTruthy();

    const podWidget = within(screen.getByRole('region', { name: 'Study Pod' }));
    expect(podWidget.getByText('Tofa')).toBeTruthy();
    expect(podWidget.getByText('Friend')).toBeTruthy();
    expect(podWidget.getByRole('link', { name: 'View standings' }).getAttribute('href')).toBe(
      '/progress',
    );

    // Recently opened spotlight & upload quick card are present.
    expect(screen.getByText('Recently opened')).toBeTruthy();
    expect(screen.getByRole('link', { name: /Add a textbook/ }).getAttribute('href')).toBe(
      '/library/new',
    );

    // Strict separation: NO chapter notes, checkpoints, or questions on /.
    expect(screen.queryByText(/Speculative Decoding/)).toBeNull();
    expect(screen.queryByText(/Tail Latency/)).toBeNull();
    expect(screen.queryByText(/Skip to checkpoint/)).toBeNull();
    expect(screen.queryByText(/Shaky concepts/)).toBeNull();
    expect(screen.queryByText(/Chapter pipeline/)).toBeNull();
    expect(screen.queryByText(/Arithmetic Intensity/)).toBeNull();

    // Top utility bar includes Search and Sign out controls.
    expect(screen.getByRole('button', { name: 'Search library' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
  });

  it('reveals a clean PS5 launch view on hover or arrow keys without exposing notes or questions', async () => {
    renderRoute('/');
    await screen.findByRole('heading', { level: 1, name: 'Welcome hub' });

    const shelf = within(screen.getByRole('region', { name: 'Book library shelf' }));
    const welcomeTile = shelf.getByRole('button', { name: 'Welcome' });
    welcomeTile.focus();
    fireEvent.keyDown(welcomeTile, { key: 'ArrowRight' });

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Inference Engineering' }),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Open Book' })).toBeTruthy();

    const progressCard = within(
      screen.getByRole('complementary', { name: 'Inference Engineering progress' }),
    );
    expect(progressCard.getByText('42%')).toBeTruthy();
    expect(progressCard.getByText('15 of 36 sections')).toBeTruthy();
    expect(progressCard.getByText('20 of 36 ready')).toBeTruthy();

    // Still NO chapters, checkpoints, or shaky concepts on /.
    expect(screen.queryByText(/Speculative Decoding/)).toBeNull();
    expect(screen.queryByText(/Shaky concepts/)).toBeNull();
    expect(await axeViolations()).toEqual([]);

    // Hovering the second book reveals its launch view with a Remove control.
    const secondTile = shelf.getByRole('button', { name: 'Open Systems Performance Notes' });
    fireEvent.mouseEnter(secondTile);
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Systems Performance Notes' }),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Remove Systems Performance Notes' })).toBeTruthy();

    // Home returns cleanly to Welcome.
    fireEvent.keyDown(shelf.getByRole('button', { name: 'Open Inference Engineering' }), {
      key: 'Home',
    });
    expect(await screen.findByRole('heading', { level: 1, name: 'Welcome hub' })).toBeTruthy();
  });

  it('activates a book and navigates to /book with its Continue reading banner when clicking a tile', async () => {
    const { router } = renderRoute('/');
    await screen.findByRole('heading', { level: 1, name: 'Welcome hub' });

    const shelf = within(screen.getByRole('region', { name: 'Book library shelf' }));
    fireEvent.click(shelf.getByRole('button', { name: 'Open Systems Performance Notes' }));

    await screen.findByRole('heading', { level: 2, name: 'Chapter 1 · Queues' });
    expect(router.state.location.pathname).toBe('/book');
    expect(window.localStorage.getItem('fp:active-book')).toBe('systems-notes');

    // Continue reading banner appears inside /book now.
    expect(await screen.findByRole('heading', { name: '1.2 Tail Latency' })).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
  });

  it('removes a non-default book and resets the active book to the remaining book', async () => {
    window.localStorage.setItem('fp:active-book', 'systems-notes');
    renderRoute('/');
    await screen.findByRole('heading', { level: 1, name: 'Welcome hub' });

    const shelf = within(screen.getByRole('region', { name: 'Book library shelf' }));
    fireEvent.mouseEnter(shelf.getByRole('button', { name: 'Open Systems Performance Notes' }));
    await screen.findByRole('heading', { level: 1, name: 'Systems Performance Notes' });

    fireEvent.click(screen.getByRole('button', { name: 'Remove Systems Performance Notes' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm remove' }));

    expect(await screen.findByRole('heading', { level: 1, name: 'Welcome hub' })).toBeTruthy();
    expect(window.localStorage.getItem('fp:active-book')).toBe('inference-engineering');

    const updatedShelf = within(screen.getByRole('region', { name: 'Book library shelf' }));
    expect(updatedShelf.getAllByRole('button')).toHaveLength(2);
    expect(updatedShelf.getByRole('button', { name: 'Welcome' })).toBeTruthy();
    expect(updatedShelf.getByRole('button', { name: 'Open Inference Engineering' })).toBeTruthy();
    expect(updatedShelf.getByRole('link', { name: 'Add textbook' })).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
  });
});

describe('progress page', () => {
  it('shows tiles, the heatmap, patterns, mastery and the recall queue', async () => {
    renderRoute('/progress');
    await screen.findByRole('heading', { name: 'Study days' });

    expect(screen.getByText('31.5h')).toBeTruthy();
    expect(screen.getByText('finish around 30 Jan 2027')).toBeTruthy();
    expect(screen.getByRole('img', { name: /study days? in the last 12 weeks/ })).toBeTruthy();
    expect(screen.getByText('Tuesday')).toBeTruthy();
    expect(screen.getByText('28 min')).toBeTruthy();
    expect(screen.getByText(/1\.8 vs 2\.1 sections a week/)).toBeTruthy();
    expect(screen.getByRole('meter', { name: 'You mastery' }).getAttribute('aria-valuenow')).toBe(
      '72',
    );
    expect(
      screen.getByRole('meter', { name: 'Friend mastery' }).getAttribute('aria-valuenow'),
    ).toBe('65');
    expect(screen.getByRole('button', { name: /Start recall/ })).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
  });
});
