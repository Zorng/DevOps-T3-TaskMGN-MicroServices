import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router';
import { isForbidden, isNotFound } from '../api/errors';
import { describeError, fieldReason } from '../api/messages';
import { isVersionConflict } from '../api/mutations';
import { usePageLoader } from '../api/usePageLoader';
import { useAuth } from '../auth/AuthProvider';
import { EmptyState } from '../components/EmptyState';
import { ErrorState } from '../components/ErrorState';
import { LoadingState } from '../components/LoadingState';
import { TaskRow } from '../tasks/TasksSection';
import { moveTask, needsReread, tasksPath, type Task } from '../tasks/tasksApi';
import { etagForVersion, getWorkspace, type Workspace } from '../workspaces/workspacesApi';
import { boardRoute, listBoards, type Board } from './boardsApi';

type View =
    | { kind: 'loading' }
    | { kind: 'ready'; workspace: Workspace; boards: Board[] }
    | { kind: 'gone' }
    | { kind: 'error'; message: string };

type Notice = { kind: 'ok' | 'error'; text: string };

interface ColumnProps {
    workspace: Workspace;
    board: Board;
    boards: Board[];
    /** Bumped after a move, so every column reads the server's list again. */
    version: number;
    busy: boolean;
    onMove: (task: Task, boardId: string) => void;
}

function Column({ workspace, board, boards, version, busy, onMove }: ColumnProps) {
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

    const titleId = `column-${board.id}`;
    return (
        <section className="column" aria-labelledby={titleId}>
            <header className="column-head">
                <h2 id={titleId}>{board.name}</h2>
                <span className="badge" aria-label={`${items.length}${hasMore ? ' or more' : ''} tasks`}>
                    {items.length}
                    {hasMore ? '+' : ''}
                </span>
                <Link className="column-link" to={boardRoute(workspace.id, board.id)}>
                    {`Open ${board.name}`}
                </Link>
            </header>
            {status === 'loading' && items.length === 0 && <LoadingState label={`Loading ${board.name}…`} />}
            {status === 'error' && items.length === 0 && error && (
                <ErrorState message={describeError(error)} onRetry={loadMore} />
            )}
            {status === 'ready' && items.length === 0 && <p className="column-empty">No tasks in this column.</p>}
            {items.length > 0 && (
                <ul aria-label={`Tasks in ${board.name}`} className="card-grid task-grid">
                    {items.map((task) => (
                        <TaskRow key={task.id} task={task} boards={boards} busy={busy} onMove={onMove} />
                    ))}
                </ul>
            )}
            {status === 'ready' && hasMore && (
                <button type="button" onClick={loadMore}>
                    {`Load more in ${board.name}`}
                </button>
            )}
        </section>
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

    useEffect(() => {
        if (!workspaceId) {
            setView({ kind: 'gone' });
            return;
        }
        const controller = new AbortController();
        setView({ kind: 'loading' });
        void Promise.all([getWorkspace(client, workspaceId, controller.signal), listBoards(client, workspaceId, controller.signal)]).then(
            ([loaded, boards]) => {
                if (!controller.signal.aborted) setView({ kind: 'ready', workspace: loaded.workspace, boards });
            },
            (error: unknown) => {
                if (controller.signal.aborted) return;
                if (isNotFound(error) || isForbidden(error)) setView({ kind: 'gone' });
                else setView({ kind: 'error', message: describeError(error) });
            },
        );
        return () => controller.abort();
    }, [client, workspaceId, reloads]);

    const handleMove = useCallback(
        async (task: Task, boardId: string) => {
            if (movingId || view.kind !== 'ready') return;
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
            } finally {
                setMovingId(null);
            }
        },
        [client, movingId, view],
    );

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
    return (
        <>
            <p className="back-link">
                <Link to={`/workspaces/${encodeURIComponent(workspace.id)}`}>{`Back to ${workspace.name}`}</Link>
            </p>
            <div className="page-head">
                <div>
                    <h1>Board view</h1>
                    <p>{`Every board in ${workspace.name} as a column. Use “Move to…” on a task to change its status.`}</p>
                </div>
            </div>
            {notice && <p role={notice.kind === 'error' ? 'alert' : 'status'}>{notice.text}</p>}
            {boards.length === 0 ? (
                <EmptyState
                    title="No boards yet"
                    message="Create the first board, for example Todo, from the workspace page."
                />
            ) : (
                <div className="kanban">
                    {boards.map((board) => (
                        <Column
                            key={board.id}
                            workspace={workspace}
                            board={board}
                            boards={boards}
                            version={version}
                            busy={movingId !== null}
                            onMove={(task, boardId) => void handleMove(task, boardId)}
                        />
                    ))}
                </div>
            )}
        </>
    );
}
