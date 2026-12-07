import { Link } from 'react-router';

export function WorkspacesPage() {
    return <h1>Workspaces</h1>;
}

export function NotFoundPage() {
    return (
        <div className="not-found">
            <h1>Page not found</h1>
            <p>The page you are looking for does not exist, or it has moved.</p>
            <Link className="button primary" to="/">
                Back to home
            </Link>
        </div>
    );
}