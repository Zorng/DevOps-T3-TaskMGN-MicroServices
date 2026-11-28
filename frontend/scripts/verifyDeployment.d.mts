export interface CheckResult {
    name: string;
    status: 'pass' | 'fail' | 'warn';
    detail: string;
}
export interface VerifyOptions {
    site: string;
    api: string;
    origin?: string;
    allowInsecure?: boolean;
    fetchImpl?: typeof fetch;
}
export function verifyDeployment(options: VerifyOptions): Promise<CheckResult[]>;
