import { NavLink, Outlet } from 'react-router';
import { useAuth } from '../auth/AuthProvider';
import { AuthControls } from './AuthControls';

export function AppShell() {
  const { snapshot } = useAuth();
    return (
        <>
            <a href="#main-content">Skip to content</a>
            <div className={snapshot.status === 'signed_in' ? 'app' : 'app app-guest'}>
                <header>
                    <span className="brand">Task Management</span>
                    {snapshot.status === 'signed_in' && (
                        <nav aria-label="Main">
                            <NavLink to="/" end>
                                Home
                            </NavLink>
                            <NavLink to="/workspaces">Workspaces</NavLink>
                            <NavLink to="/invitations">Invitations</NavLink>
                            <NavLink to="/notifications">Notifications</NavLink>
                        </nav>
                    )}
                    <AuthControls />
                </header>
                <main id="main-content" tabIndex={-1}>
                    <Outlet />
                </main>
            </div>
        </>
    );
}