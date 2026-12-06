/** External links used by the landing page (single source of truth). */
export const REPO_URL = 'https://github.com/vitormenoli/agent-office-3d';
export const PAGES_URL = 'https://vitormenoli.github.io/agent-office-3d/';
export const ISSUES_URL = `${REPO_URL}/issues`;
export const ADAPTER_REQUEST_URL = `${REPO_URL}/issues/new?template=adapter_request.yml`;
export const RELEASES_URL = `${REPO_URL}/releases`;

/** Link to a file in the repository on GitHub (main branch). */
export function repoFile(path: string): string {
  return `${REPO_URL}/blob/main/${path}`;
}

export const DOCS = {
  installation: repoFile('docs/installation.md'),
  claudeCode: repoFile('docs/claude-code-integration.md'),
  troubleshooting: repoFile('docs/troubleshooting.md'),
  architecture: repoFile('docs/architecture.md'),
  privacy: repoFile('docs/privacy.md'),
  uninstall: repoFile('docs/uninstall.md'),
  adapters: repoFile('docs/adapters.md'),
  contributing: repoFile('CONTRIBUTING.md'),
  security: repoFile('SECURITY.md'),
  license: repoFile('LICENSE'),
  changelog: repoFile('CHANGELOG.md'),
  attributions: repoFile('ATTRIBUTIONS.md'),
} as const;

export const AUTHOR = {
  name: 'Vitor Menoli',
  site: 'https://vitormenoli.com/',
  github: 'https://github.com/vitormenoli',
  discord: 'https://discord.gg/bMq8GC7dJV',
} as const;
