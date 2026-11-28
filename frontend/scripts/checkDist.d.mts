export interface DistProblem {
    file: string;
    problem: string;
}
export const FORBIDDEN: { rule: string; pattern: RegExp }[];
export function scanDist(
    dir: string,
    options?: { expectApiUrl?: string },
): { files: number; problems: DistProblem[] };
