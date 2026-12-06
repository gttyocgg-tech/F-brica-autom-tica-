// Named import lets esbuild inline only the version string, not all of package.json.
import { version } from '../package.json';

export const SERVER_NAME = 'agent-office-3d';
export const SERVER_VERSION: string = typeof version === 'string' ? version : '0.0.0';
