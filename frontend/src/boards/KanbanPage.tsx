import {
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
    type DragEvent,
    type FormEvent,
} from 'react';
import { Link, useParams } from 'react-router';
import { isForbidden, isNotFound } from '../api/errors';
import { describeError, fieldReason } from '../api/messages';
import { isVersionConflict } from '../api/mutations';
import { usePageLoader } from '../api/usePageLoader';
import { useAuth } from '../auth/AuthProvider';
import { Avatar } from '../components/Avatar';
import { EmptyState } from '../components/EmptyState';
import { ErrorState } from '../components/ErrorState';
import { LoadingState } from '../components/LoadingState';
import {
    checkTaskForm,
    createTaskAttempt,
    moveTask,
    needsReread,
    serverFieldErrors,
    taskRoute,
    tasksPath,
    type Task,
} from '../tasks/tasksApi';
import { etagForVersion, getWorkspace, type Workspace } from '../workspaces/workspacesApi';
import { boardRoute, listBoards, type Board } from './boardsApi';

type View =
    | { kind: 'loading' }
    | { kind: 'ready'; workspace: Workspace; boards: Board[] }
    | { kind: 'gone' }
    | { kind: 'error'; message: string };

type Notice = { kind: 'ok' | 'error'; text: string };

/** The toolbar's filters. They only narrow what is already loaded; nothing is sent to the server. */
interface Filters {
    query: string;
    /** '' = everyone, UNASSIGNED = nobody, otherwise a user id. */
    assignee: string;
}

const UNASSIGNED = 'unassigned';
const NO_FILTERS: Filters = { query: '', assignee: '' };

function hasFilters(filters: Filters): boolean {
    return filters.query.trim() !== '' || filters.assignee !== '';
}

function matchesFilters(task: Task, filters: Filters): boolean {
    if (filters.assignee === UNASSIGNED && task.assignee) return false;
    if (filters.assignee !== '' && filters.assignee !== UNASSIGNED && task.assignee?.id !== filters.assignee) {
        return false;
    }
    const query = filters.query.trim().toLowerCase();
    if (query === '') return true;
    return `#${task.number} ${task.title} ${task.assignee?.display_name ?? ''}`.toLowerCase().includes(query);
}

interface LoadedColumn {
    items: Task[];
    hasMore: boolean;
}

interface PendingCreate {
    key: string;
    create: ReturnType<typeof createTaskAttempt>;
}

interface CardProps {
    task: Task;
    boards: Board[];
    /** Any move is running, so every card is locked until it ends. */
    locked: boolean;
    moving: boolean;
    dragging: boolean;
    onMove: (task: Task, boardId: string) => void;
    onDragStart: (task: Task, event: DragEvent<HTMLLIElement>) => void;
    onDragEnd: () => void;
}

/** A task card: identifier and title (the whole card opens the task), then due date, move control and assignee. */
function KanbanCard({ task, boards, locked, moving, dragging, onMove, onDragStart, onDragEnd }: CardProps) {
    const others = boards.filter((board) => board.id !== task.board_id);
    const className = ['kcard', dragging ? 'is-dragging' : '', moving ? 'is-moving' : ''].filter(Boolean).join(' ');
    return (
        <li
            className={className}
            draggable={!locked}
            aria-busy={moving || undefined}
            onDragStart={(event) => onDragStart(task, event)}
            onDragEnd={onDragEnd}
        >
            <div className="kcard-body">
                <Link className="kcard-link" to={taskRoute(task.workspace_id, task.id)} draggable={false}>
                    <span className="kcard-id">{`#${task.number}`}</span>{' '}
                    <span className="kcard-title">{task.title}</span>
                </Link>
                <div className="kcard-foot">
                    {task.due_date && <span className="chip chip-due">{`Due ${task.due_date}`}</span>}
                    {others.length > 0 && (
                        <select
                            className="kcard-move"
                            aria-label={`Move task #${task.number} to another column`}
                            value=""
                            disabled={locked}
                            onChange={(event) => {
                                if (event.target.value !== '') onMove(task, event.target.value);
                            }}
                        >
                            <option value="">Move to…</option>
                            {others.map((board) => (
                                <option key={board.id} value={board.id}>
                                    {board.name}
                                </option>
                            ))}
                        </select>
                    )}
                    {task.assignee ? (
                        <span className="kcard-assignee" title={task.assignee.display_name}>
                            <Avatar name={task.assignee.display_name} />
                            <span className="sr-only">{`Assigned to ${task.assignee.display_name}`}</span>
                        </span>
                    ) : (
                        <span className="sr-only">Unassigned</span>
                    )}
                </div>
            </div>
        </li>
    );
}

interface AddItemProps {
    workspace: Workspace;
    board: Board;
    onCreated: (task: Task) => void;
    /** Re-read the workspace and boards after a refusal that may mean something changed. */
    onStale: () => Promise<void>;
}

/** "+ Add item" at the foot of a column: a title field that creates a task in that column. */
function AddItem({ workspace, board, onCreated, onStale }: AddItemProps) {
    const { client } = useAuth();
    const [open, setOpen] = useState(false);
    const [title, setTitle] = useState('');
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState<string | null>(null);
    const pending = useRef<PendingCreate | null>(null);
    const input = useRef<HTMLInputElement>(null);
    const trigger = useRef<HTMLButtonElement>(null);
    const wasOpen = useRef(false);

    // Move focus into the field, and back to the trigger when the form closes.
    useEffect(() => {
        if (open) input.current?.focus();
        else if (wasOpen.current) trigger.current?.focus();
        wasOpen.current = open;
    }, [open]);

    function close() {
        setOpen(false);
        setMessage(null);
    }

    async function handleSubmit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (busy) return;
        const check = checkTaskForm({
            boardId: board.id,
            title,
            description: '',
            assigneeId: '',
            startDate: '',
            dueDate: '',
        });
        if (!check.ok) {
            setMessage(check.errors.title ?? check.errors.board_id ?? 'Check the title and try again.');
            return;
        }
        setBusy(true);
        setMessage(null);

        // One create intention = one idempotency key, so a retry after an unclear failure cannot create twice.
        const key = JSON.stringify(check.input);
        let current = pending.current;
        if (!current || current.key !== key || current.create.attempt.state === 'rejected') {
            current = { key, create: createTaskAttempt(client, workspace.id, check.input) };
            pending.current = current;
        }
        try {
            const created = await current.create.send();
            pending.current = null;
            setTitle('');
            setOpen(false);
            onCreated(created.task);
        } catch (caught) {
            const fields = serverFieldErrors(caught);
            const text = fields.title ?? fields.board_id ?? describeError(caught, 'The task could not be created.');
            setMessage(
                current.create.attempt.state === 'retryable'
                    ? `${text} Press “Add” again to retry. It will not create a duplicate.`
                    : text,
            );
            if (fields.board_id || isNotFound(caught) || isForbidden(caught)) await onStale();
        } finally {
            setBusy(false);
        }
    }

    if (!open) {
        return (
            <button
                type="button"
                className="column-add"
                ref={trigger}
                aria-label={`Add item to ${board.name}`}
                onClick={() => setOpen(true)}
            >
                Add item
            </button>
        );
    }

    return (
        <form
            className="column-compose"
            aria-label={`Add item to ${board.name}`}
            noValidate
            onSubmit={(event) => void handleSubmit(event)}
            onKeyDown={(event) => {
                if (event.key === 'Escape' && !busy) close();
            }}
        >
            <label htmlFor={`add-item-${board.id}`} className="sr-only">
                {`Title of the new item in ${board.name}`}
            </label>
            <input
                id={`add-item-${board.id}`}
                ref={input}
                value={title}
                placeholder="Enter a title for the item…"
                autoComplete="off"
                aria-invalid={message !== null}
                aria-describedby={message ? `add-item-${board.id}-message` : undefined}
                onChange={(event) => setTitle(event.target.value)}
            />
            {message && (
                <p id={`add-item-${board.id}-message`} role="alert">
                    {message}
                </p>
            )}
            <div className="compose-actions">
                <button type="submit" className="primary" disabled={busy} aria-busy={busy}>
                    Add
                </button>
                <button type="button" disabled={busy} onClick={close}>
                    Cancel
                </button>
            </div>
        </form>
    );
}

interface ColumnProps {
    workspace: Workspace;
    board: Board;
    boards: Board[];
    filters: Filters;
    /** Bumped after a move or a reload, so every column reads the server's list again. */
    version: number;
    movingId: string | null;
    draggingTask: Task | null;
    isDropTarget: boolean;
    onMove: (task: Task, boardId: string) => void;
    onLoaded: (boardId: string, loaded: LoadedColumn) => void;
    onNotice: (notice: Notice) => void;
    onStale: () => Promise<void>;
    onDragStart: (task: Task, event: DragEvent<HTMLLIElement>) => void;
    onDragEnd: () => void;
    onDragOverColumn: (boardId: string) => void;
    onDragLeaveColumn: (boardId: string) => void;
    onDropOnColumn: (boardId: string) => void;
}

function Column({
    workspace,
    board,
    boards,
    filters,
    version,
    movingId,
    draggingTask,
    isDropTarget,
    onMove,
    onLoaded,
    onNotice,
    onStale,
    onDragStart,
    onDragEnd,
    onDragOverColumn,
    onDragLeaveColumn,
    onDropOnColumn,
}: ColumnProps) {
    const { client } = useAuth();
    const { items, status, error, hasMore, loadMore, reload } = usePageLoader<Task>(client, {
        path: tasksPath(workspace.id),
        query: { board_id: board.id },
    });

    const reloadRef = useRef(reload);
    reloadRef.current = reload;
    useEffect(() => {
        if (version > 0) reloadRef.current();
    }, [version]);

    // The loader fills its list in place, so report a copy whenever a page has arrived.
    const itemsRef = useRef(items);
    itemsRef.current = items;
    useEffect(() => {
        if (status === 'ready') onLoaded(board.id, { items: [...itemsRef.current], hasMore });
    }, [status, items.length, hasMore, board.id, onLoaded]);

    const visible = items.filter((task) => matchesFilters(task, filters));
    const filtering = hasFilters(filters);
    // A card can only be dropped on a column it is not already in.
    const accepts = draggingTask !== null && draggingTask.board_id !== board.id;

    const titleId = `column-${board.id}`;
    return (
        <section
            className={isDropTarget ? 'column is-drop-target' : 'column'}
            aria-labelledby={titleId}
            onDragOver={(event) => {
                if (!accepts) return;
                event.preventDefault();
                if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
                if (!isDropTarget) onDragOverColumn(board.id);
            }}
            onDragLeave={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node | null)) onDragLeaveColumn(board.id);
            }}
            onDrop={(event) => {
                if (!accepts) return;
                event.preventDefault();
                onDropOnColumn(board.id);
            }}
        >
            <header className="column-head">
                <h2 id={titleId}>{board.name}</h2>
                <span className="badge" aria-label={`${visible.length}${hasMore ? ' or more' : ''} tasks`}>
                    {visible.length}
                    {hasMore ? '+' : ''}
                </span>
                <Link className="column-link" to={boardRoute(workspace.id, board.id)} aria-label={`Open ${board.name}`}>
                    Open
                </Link>
            </header>
            <div className="column-cards">
                {status === 'loading' && items.length === 0 && <LoadingState label={`Loading ${board.name}…`} />}
                {status === 'error' && items.length === 0 && error && (
                    <ErrorState message={describeError(error)} onRetry={loadMore} />
                )}
                {status === 'ready' && items.length === 0 && (
                    <p className="column-empty">{accepts ? 'Drop here to move the task.' : 'No tasks in this column.'}</p>
                )}
                {items.length > 0 && visible.length === 0 && (
                    <p className="column-empty">{filtering ? 'No tasks match the filters.' : 'No tasks in this column.'}</p>
                )}
                {visible.length > 0 && (
                    <ul aria-label={`Tasks in ${board.name}`} className="kanban-list">
                        {visible.map((task) => (
                            <KanbanCard
                                key={task.id}
                                task={task}
                                boards={boards}
                                locked={movingId !== null}
                                moving={movingId === task.id}
                                dragging={draggingTask?.id === task.id}
                                onMove={onMove}
                                onDragStart={onDragStart}
                                onDragEnd={onDragEnd}
                            />
                        ))}
                    </ul>
                )}
                {items.length > 0 && status === 'error' && error && (
                    <ErrorState message={describeError(error)} onRetry={loadMore} retryLabel="Try loading more again" />
                )}
                {status === 'ready' && hasMore && (
                    <button type="button" className="column-more" onClick={loadMore}>
                        {`Load more in ${board.name}`}
                    </button>
                )}
            </div>
            <AddItem
                workspace={workspace}
                board={board}
                onStale={onStale}
                onCreated={(task) => {
                    onNotice({ kind: 'ok', text: `Task #${task.number} “${task.title}” created in ${board.name}.` });
                    reload();
                }}
            />
        </section>
    );
}

interface ToolbarProps {
    filters: Filters;
    assignees: [string, string][];
    onChange: (filters: Filters) => void;
    onReload: () => void;
}

/** Compact controls above the board: search, assignee filter, clear and reload. */
function Toolbar({ filters, assignees, onChange, onReload }: ToolbarProps) {
    return (
        <div className="board-toolbar" role="toolbar" aria-label="Board controls">
            <label htmlFor="board-search" className="sr-only">
                Search tasks
            </label>
            <input
                id="board-search"
                type="search"
                className="toolbar-search"
                value={filters.query}
                placeholder="Filter by title, #number or assignee"
                autoComplete="off"
                onChange={(event) => onChange({ ...filters, query: event.target.value })}
            />
            <label htmlFor="board-assignee" className="sr-only">
                Filter by assignee
            </label>
            <select
                id="board-assignee"
                className="toolbar-assignee"
                value={filters.assignee}
                onChange={(event) => onChange({ ...filters, assignee: event.target.value })}
            >
                <option value="">All assignees</option>
                <option value={UNASSIGNED}>Unassigned</option>
                {assignees.map(([id, name]) => (
                    <option key={id} value={id}>
                        {name}
                    </option>
                ))}
            </select>
            {hasFilters(filters) && (
                <button type="button" className="ghost" onClick={() => onChange(NO_FILTERS)}>
                    Clear filters
                </button>
            )}
            <button type="button" className="toolbar-reload" onClick={onReload}>
                Reload
            </button>
        </div>
    );
}

export function KanbanPage() {
    const { workspaceId } = useParams();
    const { client } = useAuth();
    const [view, setView] = useState<View>({ kind: 'loading' });
    const [reloads, setReloads] = useState(0);
    const [version, setVersion] = useState(0);
    const [movingId, setMovingId] = useState<string | null>(null);
    const [notice, setNotice] = useState<Notice | null>(null);
    const [filters, setFilters] = useState<Filters>(NO_FILTERS);
    const [loaded, setLoaded] = useState<Record<string, LoadedColumn>>({});
    const [draggingTask, setDraggingTask] = useState<Task | null>(null);
    const [overBoard, setOverBoard] = useState<string | null>(null);

    useEffect(() => {
        if (!workspaceId) {
            setView({ kind: 'gone' });
            return;
        }
        const controller = new AbortController();
        setView({ kind: 'loading' });
        void Promise.all([getWorkspace(client, workspaceId, controller.signal), listBoards(client, workspaceId, controller.signal)]).then(
            ([loadedWorkspace, boards]) => {
                if (!controller.signal.aborted) setView({ kind: 'ready', workspace: loadedWorkspace.workspace, boards });
            },
            (error: unknown) => {
                if (controller.signal.aborted) return;
                if (isNotFound(error) || isForbidden(error)) setView({ kind: 'gone' });
                else setView({ kind: 'error', message: describeError(error) });
            },
        );
        return () => controller.abort();
    }, [client, workspaceId, reloads]);

    /** Re-read the workspace and its boards in place. A failed re-read keeps what is on screen. */
    const refreshView = useCallback(async () => {
        if (!workspaceId) return;
        try {
            const [loadedWorkspace, boards] = await Promise.all([
                getWorkspace(client, workspaceId),
                listBoards(client, workspaceId),
            ]);
            setView({ kind: 'ready', workspace: loadedWorkspace.workspace, boards });
            setVersion((n) => n + 1);
        } catch (error) {
            if (isNotFound(error) || isForbidden(error)) setView({ kind: 'gone' });
        }
    }, [client, workspaceId]);

    const handleLoaded = useCallback((boardId: string, column: LoadedColumn) => {
        setLoaded((current) => ({ ...current, [boardId]: column }));
    }, []);

    const clearDrag = useCallback(() => {
        setDraggingTask(null);
        setOverBoard(null);
    }, []);

    const handleMove = useCallback(
        async (task: Task, boardId: string) => {
            if (movingId || view.kind !== 'ready' || task.board_id === boardId) return;
            const destination = view.boards.find((item) => item.id === boardId)?.name ?? 'the board';
            setMovingId(task.id);
            setNotice(null);
            try {
                await moveTask(client, task.workspace_id, task.id, boardId, etagForVersion(task.version));
                setNotice({ kind: 'ok', text: `Task #${task.number} moved to ${destination}.` });
                setVersion((n) => n + 1);
            } catch (caught) {
                if (needsReread(caught)) setVersion((n) => n + 1);
                const text =
                    fieldReason(caught, 'board_id') ??
                    (isNotFound(caught)
                        ? `Task #${task.number} is no longer available.`
                        : describeError(caught, `Task #${task.number} could not be moved.`));
                setNotice({ kind: 'error', text: isVersionConflict(caught) ? `${text} The latest lists are shown.` : text });
                if (isNotFound(caught) || isForbidden(caught) || fieldReason(caught, 'board_id')) await refreshView();
            } finally {
                setMovingId(null);
            }
        },
        [client, movingId, view, refreshView],
    );

    const handleDragStart = useCallback(
        (task: Task, event: DragEvent<HTMLLIElement>) => {
            if (movingId) {
                event.preventDefault();
                return;
            }
            if (event.dataTransfer) {
                event.dataTransfer.effectAllowed = 'move';
                event.dataTransfer.setData('text/plain', `#${task.number}`); // Firefox starts no drag without data
            }
            setNotice(null);
            setDraggingTask(task);
        },
        [movingId],
    );

    const handleDrop = useCallback(
        (boardId: string) => {
            const task = draggingTask;
            clearDrag();
            if (task) void handleMove(task, boardId);
        },
        [draggingTask, clearDrag, handleMove],
    );

    const assignees = useMemo(() => {
        const people = new Map<string, string>();
        for (const column of Object.values(loaded)) {
            for (const task of column.items) {
                if (task.assignee) people.set(task.assignee.id, task.assignee.display_name);
            }
        }
        return [...people].sort((a, b) => a[1].localeCompare(b[1]));
    }, [loaded]);

    if (view.kind === 'loading') return <LoadingState label="Loading board view…" />;
    if (view.kind === 'error') return <ErrorState message={view.message} onRetry={() => setReloads((n) => n + 1)} />;
    if (view.kind === 'gone' || !workspaceId) {
        return (
            <>
                <EmptyState
                    title="Workspace not available"
                    message="This workspace may have been deleted, or you may no longer have access to it."
                />
                <p>
                    <Link to="/workspaces">Back to workspaces</Link>
                </p>
            </>
        );
    }

    const { workspace, boards } = view;
    const partlyLoaded = Object.values(loaded).some((column) => column.hasMore);
    return (
        <div className="kanban-page">
            <p className="back-link">
                <Link to={`/workspaces/${encodeURIComponent(workspace.id)}`}>{`Back to ${workspace.name}`}</Link>
            </p>
            <div className="page-head">
                <div>
                    <h1>Board view</h1>
                    <p>{`Every board in ${workspace.name} as a column. Drag a card to another column, or use its “Move to…” menu, to change its status.`}</p>
                </div>
            </div>
            {boards.length > 0 && (
                <Toolbar
                    filters={filters}
                    assignees={assignees}
                    onChange={setFilters}
                    onReload={() => {
                        setNotice(null);
                        setVersion((n) => n + 1);
                    }}
                />
            )}
            {boards.length > 0 && hasFilters(filters) && partlyLoaded && (
                <p className="toolbar-hint">Filters apply to the tasks loaded so far. Use “Load more” in a column to include others.</p>
            )}
            {notice && <p role={notice.kind === 'error' ? 'alert' : 'status'}>{notice.text}</p>}
            {boards.length === 0 ? (
                <EmptyState
                    title="No boards yet"
                    message="Create the first board, for example Todo, from the workspace page."
                />
            ) : (
                <div className="board-scroll" role="region" aria-label="Board columns" tabIndex={0}>
                    <div className="kanban">
                        {boards.map((board) => (
                            <Column
                                key={board.id}
                                workspace={workspace}
                                board={board}
                                boards={boards}
                                filters={filters}
                                version={version}
                                movingId={movingId}
                                draggingTask={draggingTask}
                                isDropTarget={overBoard === board.id}
                                onMove={(task, boardId) => void handleMove(task, boardId)}
                                onLoaded={handleLoaded}
                                onNotice={setNotice}
                                onStale={refreshView}
                                onDragStart={handleDragStart}
                                onDragEnd={clearDrag}
                                onDragOverColumn={setOverBoard}
                                onDragLeaveColumn={(boardId) => setOverBoard((current) => (current === boardId ? null : current))}
                                onDropOnColumn={handleDrop}
                            />
                        ))}
                    </div>
                </div>
            )}
        </div>
    );
}