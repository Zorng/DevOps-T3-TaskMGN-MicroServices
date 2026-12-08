import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { http, HttpResponse } from 'msw';
import { beforeEach, describe, expect, it } from 'vitest';
import {
    BOARD_ID,
    boardFixture,
    errorBodyFixture,
    OWNER_ID,
    taskFixture,
    TASK_ID,
    WORKSPACE_ID,
    workspaceFixture,
} from '../test/fixtures';
import { API, renderApp } from '../test/renderApp';
import { server } from '../test/server';

const wsUrl = `${API}/workspaces/${WORKSPACE_ID}`;
const tasksUrl = `${wsUrl}/tasks`;
const DONE_ID = '00000000-0000-4000-8000-000000000005';
const SECOND_TASK_ID = '00000000-0000-4000-8000-000000000016';
const THIRD_TASK_ID = '00000000-0000-4000-8000-000000000026';
const TODO = boardFixture();
const DONE = boardFixture({ id: DONE_ID, name: 'Done' });

const FIRST = taskFixture();
const SECOND = taskFixture({
    id: SECOND_TASK_ID,
    number: 2,
    title: 'Write the docs',
    assignee: null,
    due_date: null,
});
const THIRD = taskFixture({
    id: THIRD_TASK_ID,
    board_id: DONE_ID,
    number: 3,
    title: 'Ship the release',
    assignee: { id: OWNER_ID, display_name: 'Example Owner' },
});

type TaskBody = ReturnType<typeof taskFixture>;
let store: TaskBody[] = [];

const open = () => renderApp({ signedIn: true, path: `/workspaces/${WORKSPACE_ID}/board` });
const column = (name: string) => screen.getByRole('region', { name });
const cardOf = (name: string) => {
    const card = screen.getByRole('link', { name }).closest('li');
    if (!card) throw new Error(`No card for ${name}`);
    return card;
};

beforeEach(() => {
    store = [FIRST, SECOND, THIRD];
    server.use(
        http.get(wsUrl, () => HttpResponse.json(workspaceFixture(), { headers: { ETag: '"2"' } })),
        http.get(`${wsUrl}/boards`, () => HttpResponse.json({ items: [TODO, DONE] })),
        http.get(tasksUrl, ({ request }) => {
            const boardId = new URL(request.url).searchParams.get('board_id');
            return HttpResponse.json({ items: store.filter((task) => task.board_id === boardId), next_cursor: null });
        }),
    );
});

describe('KanbanPage layout', () => {
    it('shows one column per board with its name and task count', async () => {
        open();
        expect(await screen.findByRole('heading', { name: 'Todo' })).toBeInTheDocument();
        expect(screen.getByRole('heading', { name: 'Done' })).toBeInTheDocument();
        await waitFor(() => expect(within(column('Todo')).getByLabelText('2 tasks')).toBeInTheDocument());
        expect(within(column('Done')).getByLabelText('1 tasks')).toBeInTheDocument();
        // Every column sits inside the one sideways-scrolling region.
        const scroller = screen.getByRole('region', { name: 'Board columns' });
        expect(scroller).toContainElement(column('Todo'));
        expect(scroller).toContainElement(column('Done'));
    });

    it('shows identifier, title, due date and assignee on a card, and opens the task page from the card', async () => {
        server.use(
            http.get(`${tasksUrl}/${TASK_ID}`, () => HttpResponse.json(FIRST, { headers: { ETag: '"1"' } })),
            http.get(`${wsUrl}/members`, () => HttpResponse.json({ items: [] })),
            http.get(`${tasksUrl}/${TASK_ID}/comments`, () => HttpResponse.json({ items: [], next_cursor: null })),
        );
        const user = userEvent.setup();
        open();
        const link = await screen.findByRole('link', { name: '#1 Build task service' });
        expect(link).toHaveAttribute('href', `/workspaces/${WORKSPACE_ID}/tasks/${TASK_ID}`);
        const card = cardOf('#1 Build task service');
        expect(within(card).getByText('#1')).toBeInTheDocument();
        expect(within(card).getByText('Due 2026-11-20')).toBeInTheDocument();
        expect(within(card).getByText('Assigned to Dara')).toBeInTheDocument();
        expect(within(cardOf('#2 Write the docs')).getByText('Unassigned')).toBeInTheDocument();

        await user.click(link);
        expect(await screen.findByRole('heading', { name: '#1 Build task service' })).toBeInTheDocument();
        expect(screen.queryByRole('region', { name: 'Board columns' })).not.toBeInTheDocument();
    });

    it('keeps the link to each board', async () => {
        open();
        await screen.findByRole('heading', { name: 'Todo' });
        expect(screen.getByRole('link', { name: 'Open Todo' })).toHaveAttribute(
            'href',
            `/workspaces/${WORKSPACE_ID}/boards/${BOARD_ID}`,
        );
    });

    it('scrolls sideways inside the board, not the page', () => {
        const layout = readFileSync(join(__dirname, '../styles/layout.css'), 'utf8');
        expect(layout).toMatch(/\.board-scroll\s*{[^}]*overflow-x:\s*auto/);
        expect(layout).toMatch(/\.column\s*{[^}]*min-width:\s*22rem/);
    });

    it('explains an empty workspace', async () => {
        server.use(http.get(`${wsUrl}/boards`, () => HttpResponse.json({ items: [] })));
        open();
        expect(await screen.findByRole('heading', { name: 'No boards yet' })).toBeInTheDocument();
        expect(screen.queryByRole('toolbar')).not.toBeInTheDocument();
    });
});

describe('KanbanPage toolbar', () => {
    it('filters cards by search text and updates the counts', async () => {
        const user = userEvent.setup();
        open();
        await screen.findByRole('link', { name: '#2 Write the docs' });
        await user.type(screen.getByRole('searchbox', { name: 'Search tasks' }), 'docs');
        expect(screen.queryByRole('link', { name: '#1 Build task service' })).not.toBeInTheDocument();
        expect(screen.getByRole('link', { name: '#2 Write the docs' })).toBeInTheDocument();
        expect(within(column('Todo')).getByLabelText('1 tasks')).toBeInTheDocument();
        expect(within(column('Done')).getByText('No tasks match the filters.')).toBeInTheDocument();

        await user.click(screen.getByRole('button', { name: 'Clear filters' }));
        expect(screen.getByRole('link', { name: '#1 Build task service' })).toBeInTheDocument();
        expect(screen.getByRole('searchbox', { name: 'Search tasks' })).toHaveValue('');
    });

    it('finds a task by its number', async () => {
        const user = userEvent.setup();
        open();
        await screen.findByRole('link', { name: '#1 Build task service' });
        await user.type(screen.getByRole('searchbox', { name: 'Search tasks' }), '#3');
        expect(screen.getByRole('link', { name: '#3 Ship the release' })).toBeInTheDocument();
        expect(screen.queryByRole('link', { name: '#1 Build task service' })).not.toBeInTheDocument();
    });

    it('filters by assignee using the people on the loaded tasks, and by unassigned', async () => {
        const user = userEvent.setup();
        open();
        await screen.findByRole('link', { name: '#1 Build task service' });
        const select = screen.getByRole('combobox', { name: 'Filter by assignee' });
        await waitFor(() =>
            expect(within(select).getAllByRole('option').map((option) => option.textContent)).toEqual([
                'All assignees',
                'Unassigned',
                'Dara',
                'Example Owner',
            ]),
        );
        await user.selectOptions(select, 'Dara');
        expect(screen.getByRole('link', { name: '#1 Build task service' })).toBeInTheDocument();
        expect(screen.queryByRole('link', { name: '#2 Write the docs' })).not.toBeInTheDocument();
        expect(screen.queryByRole('link', { name: '#3 Ship the release' })).not.toBeInTheDocument();

        await user.selectOptions(select, 'Unassigned');
        expect(screen.getByRole('link', { name: '#2 Write the docs' })).toBeInTheDocument();
        expect(screen.queryByRole('link', { name: '#1 Build task service' })).not.toBeInTheDocument();
    });

    it('reads the columns again from the server on Reload', async () => {
        const user = userEvent.setup();
        open();
        await screen.findByRole('link', { name: '#1 Build task service' });
        store = [...store, taskFixture({ id: '00000000-0000-4000-8000-000000000036', number: 4, title: 'Added elsewhere' })];
        await user.click(screen.getByRole('button', { name: 'Reload' }));
        expect(await screen.findByRole('link', { name: '#4 Added elsewhere' })).toBeInTheDocument();
    });
});

describe('KanbanPage add item', () => {
    it('creates a task in that column and reads the column again', async () => {
        let seen: unknown;
        server.use(
            http.post(tasksUrl, async ({ request }) => {
                seen = await request.json();
                const created = taskFixture({
                    id: '00000000-0000-4000-8000-000000000046',
                    board_id: DONE_ID,
                    number: 4,
                    title: 'Plan the demo',
                    assignee: null,
                    due_date: null,
                    start_date: null,
                });
                store = [...store, created];
                return HttpResponse.json(created, { status: 201, headers: { ETag: '"1"' } });
            }),
        );
        const user = userEvent.setup();
        open();
        await screen.findByRole('heading', { name: 'Done' });
        await user.click(screen.getByRole('button', { name: 'Add item to Done' }));
        const form = screen.getByRole('form', { name: 'Add item to Done' });
        expect(within(form).getByLabelText('Title of the new item in Done')).toHaveFocus();
        await user.type(within(form).getByLabelText('Title of the new item in Done'), 'Plan the demo');
        await user.click(within(form).getByRole('button', { name: 'Add' }));

        expect(await screen.findByRole('link', { name: '#4 Plan the demo' })).toBeInTheDocument();
        expect(screen.getByRole('status')).toHaveTextContent('Task #4 “Plan the demo” created in Done.');
        expect(seen).toMatchObject({ board_id: DONE_ID, title: 'Plan the demo', assignee_id: null });
        expect(screen.queryByRole('form', { name: 'Add item to Done' })).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Add item to Done' })).toHaveFocus();
    });

    it('asks for a title before sending anything', async () => {
        let posts = 0;
        server.use(
            http.post(tasksUrl, () => {
                posts += 1;
                return HttpResponse.json(taskFixture(), { status: 201 });
            }),
        );
        const user = userEvent.setup();
        open();
        await screen.findByRole('heading', { name: 'Todo' });
        await user.click(screen.getByRole('button', { name: 'Add item to Todo' }));
        await user.click(within(screen.getByRole('form', { name: 'Add item to Todo' })).getByRole('button', { name: 'Add' }));
        expect(await screen.findByRole('alert')).toHaveTextContent('Enter a title.');
        expect(posts).toBe(0);
    });

    it('closes on Escape and on Cancel without creating anything', async () => {
        const user = userEvent.setup();
        open();
        await screen.findByRole('heading', { name: 'Todo' });
        await user.click(screen.getByRole('button', { name: 'Add item to Todo' }));
        await user.keyboard('{Escape}');
        expect(screen.queryByRole('form', { name: 'Add item to Todo' })).not.toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'Add item to Todo' }));
        await user.click(screen.getByRole('button', { name: 'Cancel' }));
        expect(screen.queryByRole('form', { name: 'Add item to Todo' })).not.toBeInTheDocument();
    });

    it('shows the server’s reason and keeps what was typed', async () => {
        server.use(
            http.post(tasksUrl, () =>
                HttpResponse.json(
                    errorBodyFixture('VALIDATION_FAILED', [{ field: 'title', reason: 'That title is not allowed.' }]),
                    { status: 422 },
                ),
            ),
        );
        const user = userEvent.setup();
        open();
        await screen.findByRole('heading', { name: 'Todo' });
        await user.click(screen.getByRole('button', { name: 'Add item to Todo' }));
        const form = screen.getByRole('form', { name: 'Add item to Todo' });
        await user.type(within(form).getByLabelText('Title of the new item in Todo'), 'Nope');
        await user.click(within(form).getByRole('button', { name: 'Add' }));
        expect(await within(form).findByRole('alert')).toHaveTextContent('That title is not allowed.');
        expect(within(form).getByLabelText('Title of the new item in Todo')).toHaveValue('Nope');
    });
});

describe('KanbanPage moving tasks', () => {
    const patchUrl = `${tasksUrl}/${TASK_ID}`;

    it('moves a card dropped on another column, with If-Match, and reads the columns again', async () => {
        let seen: { ifMatch: string | null; body: unknown } | undefined;
        server.use(
            http.patch(patchUrl, async ({ request }) => {
                seen = { ifMatch: request.headers.get('if-match'), body: await request.json() };
                const moved = { ...FIRST, board_id: DONE_ID, version: 2 };
                store = store.map((task) => (task.id === TASK_ID ? moved : task));
                return HttpResponse.json(moved);
            }),
        );
        open();
        await screen.findByRole('link', { name: '#1 Build task service' });

        fireEvent.dragStart(cardOf('#1 Build task service'));
        expect(within(column('Todo')).queryByText('Drop here to move the task.')).not.toBeInTheDocument();
        fireEvent.dragOver(column('Done'));
        expect(column('Done')).toHaveClass('is-drop-target');
        fireEvent.drop(column('Done'));

        expect(await screen.findByText('Task #1 moved to Done.')).toBeInTheDocument();
        await waitFor(() =>
            expect(within(column('Done')).getByRole('link', { name: '#1 Build task service' })).toBeInTheDocument(),
        );
        expect(within(column('Todo')).queryByRole('link', { name: '#1 Build task service' })).not.toBeInTheDocument();
        expect(seen).toEqual({ ifMatch: '"1"', body: { board_id: DONE_ID } });
        expect(column('Done')).not.toHaveClass('is-drop-target');
    });

    it('does nothing when a card is dropped on its own column', async () => {
        let patches = 0;
        server.use(
            http.patch(patchUrl, () => {
                patches += 1;
                return HttpResponse.json(FIRST);
            }),
        );
        open();
        await screen.findByRole('link', { name: '#1 Build task service' });
        fireEvent.dragStart(cardOf('#1 Build task service'));
        fireEvent.dragOver(column('Todo'));
        fireEvent.drop(column('Todo'));
        expect(column('Todo')).not.toHaveClass('is-drop-target');
        expect(patches).toBe(0);
    });

    it('moves a card from its “Move to…” menu, which is the way to move one without dragging', async () => {
        let seen: unknown;
        server.use(
            http.patch(patchUrl, async ({ request }) => {
                seen = await request.json();
                return HttpResponse.json({ ...FIRST, board_id: DONE_ID, version: 2 });
            }),
        );
        const user = userEvent.setup();
        open();
        await screen.findByRole('link', { name: '#1 Build task service' });
        const menu = within(cardOf('#1 Build task service')).getByLabelText('Move task #1 to another column');
        expect(within(menu).getAllByRole('option').map((option) => option.textContent)).toEqual(['Move to…', 'Done']);
        await user.selectOptions(menu, 'Done');
        expect(await screen.findByText('Task #1 moved to Done.')).toBeInTheDocument();
        expect(seen).toEqual({ board_id: DONE_ID });
    });

    it('shows the latest lists after a stale version', async () => {
        server.use(
            http.patch(patchUrl, () => HttpResponse.json(errorBodyFixture('VERSION_CONFLICT'), { status: 412 })),
        );
        open();
        await screen.findByRole('link', { name: '#1 Build task service' });
        fireEvent.dragStart(cardOf('#1 Build task service'));
        fireEvent.dragOver(column('Done'));
        fireEvent.drop(column('Done'));
        expect(await screen.findByRole('alert')).toHaveTextContent('changed by someone else');
        expect(screen.getByRole('alert')).toHaveTextContent('The latest lists are shown.');
        // The card is still where the server says it is.
        expect(within(column('Todo')).getByRole('link', { name: '#1 Build task service' })).toBeInTheDocument();
    });

    it('says so when the task is already gone', async () => {
        server.use(http.patch(patchUrl, () => HttpResponse.json(errorBodyFixture('NOT_FOUND'), { status: 404 })));
        open();
        await screen.findByRole('link', { name: '#1 Build task service' });
        fireEvent.dragStart(cardOf('#1 Build task service'));
        fireEvent.dragOver(column('Done'));
        fireEvent.drop(column('Done'));
        expect(await screen.findByRole('alert')).toHaveTextContent('Task #1 is no longer available.');
    });

    it('does not start a drag from the card link', async () => {
        open();
        const link = await screen.findByRole('link', { name: '#1 Build task service' });
        expect(link).toHaveAttribute('draggable', 'false');
        expect(cardOf('#1 Build task service')).toHaveAttribute('draggable', 'true');
    });
});

describe('KanbanPage access', () => {
    it('shows a not-available page when the workspace is hidden', async () => {
        server.use(http.get(wsUrl, () => HttpResponse.json(errorBodyFixture('NOT_FOUND'), { status: 404 })));
        open();
        expect(await screen.findByRole('heading', { name: 'Workspace not available' })).toBeInTheDocument();
    });
});