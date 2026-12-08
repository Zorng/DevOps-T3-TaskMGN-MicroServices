import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { describeError } from '../api/messages';
import { useAuth } from '../auth/AuthProvider';
import { Avatar } from '../components/Avatar';
import { ErrorState } from '../components/ErrorState';
import { LoadingState } from '../components/LoadingState';

type ProfileState =
    | { kind: 'loading' }
    | { kind: 'ready'; ownedWorkspaces: number }
    | { kind: 'error'; message: string };

export function HomePage() {
    const { snapshot, service } = useAuth();
    const [profile, setProfile] = useState<ProfileState>({ kind: 'loading' });
    const [reloads, setReloads] = useState(0);

    useEffect(() => {
        let cancelled = false;
        setProfile({ kind: 'loading' });
        service.loadMe().then(
            (me) => {
                if (!cancelled) setProfile({ kind: 'ready', ownedWorkspaces: me.owned_workspace_count });
            },
            (error: unknown) => {
                if (!cancelled) setProfile({ kind: 'error', message: describeError(error) });
            },
        );
        return () => {
            cancelled = true;
        };
    }, [service, reloads]);

    const owned = profile.kind === 'ready' ? profile.ownedWorkspaces : 0;
    return (
        <>
            <div className="hero">
                <Avatar name={snapshot.user?.display_name ?? ''} variant="lg" />
                <div>
                    <h1>Task Management</h1>
                    <p>Signed in as {snapshot.user?.display_name}.</p>
                </div>
            </div>
            {profile.kind === 'loading' && <LoadingState label="Loading your profile…" />}
            {profile.kind === 'error' && (
                <ErrorState message={profile.message} onRetry={() => setReloads((n) => n + 1)} />
            )}
            {profile.kind === 'ready' && (
                <div className="stat-card">
                    <p className="stat">You own {profile.ownedWorkspaces} of 10 workspaces.</p>
                    <span className="meter" aria-hidden="true">
                        <span style={{ width: `${Math.min(100, owned * 10)}%` }} />
                    </span>
                </div>
            )}
            <h2 className="section-title">Go to</h2>
            <div className="tiles">
                <Link to="/workspaces" className="tile tile-workspaces">
                    <strong>Your workspaces</strong>
                    <span>Create a workspace, set up boards and invite your team.</span>
                </Link>
                <Link to="/invitations" className="tile tile-invitations">
                    <strong>Your invitations</strong>
                    <span>Accept or decline invitations to join a workspace.</span>
                </Link>
                <Link to="/notifications" className="tile tile-notifications">
                    <strong>Your notifications</strong>
                    <span>See task assignments, mentions and invitations.</span>
                </Link>
            </div>
            <section className="guide" aria-labelledby="how-it-works">
                <h2 id="how-it-works">How it works</h2>
                <ol>
                    <li>
                        <strong>Create a workspace</strong> for your team or project.
                    </li>
                    <li>
                        <strong>Add boards.</strong> Each board is a status, such as Todo, In progress or Done.
                    </li>
                    <li>
                        <strong>Invite teammates</strong> by e-mail so they can join.
                    </li>
                    <li>
                        <strong>Create tasks</strong>, assign them, and move them from board to board.
                    </li>
                </ol>
            </section>
        </>
    );
}
