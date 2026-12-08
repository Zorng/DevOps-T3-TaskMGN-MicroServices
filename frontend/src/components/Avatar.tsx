const COLOR_COUNT = 6;

/** The same name always gets the same color, so a person is easy to recognise across screens. */
function colorIndex(name: string): number {
    let hash = 0;
    for (const char of name) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0;
    return hash % COLOR_COUNT;
}

interface AvatarProps {
    name: string;
    /** "lg" is used on the home page; "square" is a workspace tile rather than a person. */
    variant?: 'sm' | 'lg' | 'square';
}

/**
 * A colored circle with the first letter of a name. It is decoration only: the name is always
 * written next to it, so it is hidden from assistive technology and holds no text of its own.
 */
export function Avatar({ name, variant = 'sm' }: AvatarProps) {
    const initial = [...name.trim()][0]?.toUpperCase() ?? '?';
    return <span className={`avatar avatar-${variant} avatar-c${colorIndex(name)}`} data-initial={initial} aria-hidden="true" />;
}
