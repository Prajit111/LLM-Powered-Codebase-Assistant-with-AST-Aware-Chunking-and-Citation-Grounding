import type { EvalQuestion, RepoFile, SourceType } from '../src/types.ts';
import type { BundledRepo } from './sampleRepos.ts';

const GITHUB_API_ORIGIN = 'https://api.github.com';
const GITHUB_RAW_ORIGIN = 'https://raw.githubusercontent.com';
const MAX_FILES_TO_INDEX = 18;
const MAX_FILE_BYTES = 48_000;

function classifySourceType(filePath: string): SourceType {
  const lower = filePath.toLowerCase();
  if (lower.includes('.test.') || lower.includes('.spec.') || lower.startsWith('tests/') || lower.startsWith('__tests__/')) {
    return 'test';
  }
  if (lower.endsWith('.log') || lower.includes('/logs/') || lower.startsWith('logs/')) {
    return 'logs';
  }
  if (lower.endsWith('.md') || lower.startsWith('docs/')) {
    return 'docs';
  }
  return 'code';
}

function classifyLanguage(filePath: string): RepoFile['language'] | null {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.ts') || lower.endsWith('.tsx') || lower.endsWith('.js') || lower.endsWith('.jsx')) {
    return 'typescript';
  }
  if (lower.endsWith('.md')) {
    return 'markdown';
  }
  if (lower.endsWith('.log')) {
    return 'log';
  }
  return null;
}

export async function loadPublicGitHubRepo(repoSlugInput: string): Promise<BundledRepo> {
  const cleaned = repoSlugInput
    .trim()
    .replace(/^https?:\/\/github\.com\//i, '')
    .replace(/\.git$/i, '')
    .replace(/^\/+|\/+$/g, '');

  const parts = cleaned.split('/');
  if (parts.length !== 2 || !/^[A-Za-z0-9_.-]+$/.test(parts[0]) || !/^[A-Za-z0-9_.-]+$/.test(parts[1])) {
    throw new Error('Enter a valid public GitHub repository in "owner/repo" format.');
  }

  const [owner, repo] = parts;
  const metaUrl = `${GITHUB_API_ORIGIN}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  const metaRes = await fetch(metaUrl, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'groundwork-codebase-assistant' },
  });

  if (!metaRes.ok) {
    if (metaRes.status === 404) {
      throw new Error(`Repository "${owner}/${repo}" was not found or is private.`);
    }
    throw new Error(`GitHub API error (${metaRes.status}) when inspecting ${owner}/${repo}.`);
  }

  const meta = (await metaRes.json()) as { default_branch?: string; description?: string };
  const branch = meta.default_branch || 'main';

  const treeUrl = `${GITHUB_API_ORIGIN}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeURIComponent(branch)}?recursive=1`;
  const treeRes = await fetch(treeUrl, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'groundwork-codebase-assistant' },
  });

  if (!treeRes.ok) {
    throw new Error(`Could not list file tree for ${owner}/${repo} (${treeRes.status}).`);
  }

  const treeData = (await treeRes.json()) as {
    tree?: Array<{ path: string; type: string; size?: number }>;
  };

  const candidates = (treeData.tree ?? [])
    .filter((entry) => entry.type === 'blob')
    .filter((entry) => (entry.size ?? 0) > 0 && (entry.size ?? 0) <= MAX_FILE_BYTES)
    .filter((entry) => {
      const lang = classifyLanguage(entry.path);
      if (!lang) return false;
      const lower = entry.path.toLowerCase();
      return (
        !lower.includes('node_modules/') &&
        !lower.includes('dist/') &&
        !lower.includes('.min.') &&
        !lower.endsWith('.d.ts')
      );
    });

  // Prioritize balanced representation across code, tests, docs, and logs
  const prioritized = [
    ...candidates.filter((c) => c.path.toLowerCase() === 'readme.md'),
    ...candidates.filter((c) => classifySourceType(c.path) === 'code').slice(0, 10),
    ...candidates.filter((c) => classifySourceType(c.path) === 'test').slice(0, 4),
    ...candidates.filter((c) => classifySourceType(c.path) === 'docs' && c.path.toLowerCase() !== 'readme.md').slice(0, 3),
    ...candidates.filter((c) => classifySourceType(c.path) === 'logs').slice(0, 2),
  ];

  const uniquePaths: string[] = [];
  for (const item of prioritized) {
    if (!uniquePaths.includes(item.path) && uniquePaths.length < MAX_FILES_TO_INDEX) {
      uniquePaths.push(item.path);
    }
  }

  if (uniquePaths.length === 0) {
    throw new Error(`No TypeScript, JavaScript, Markdown, or log files found in ${owner}/${repo}.`);
  }

  const files: RepoFile[] = [];
  await Promise.all(
    uniquePaths.map(async (filePath) => {
      const rawUrl = `${GITHUB_RAW_ORIGIN}/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(branch)}/${filePath.split('/').map(encodeURIComponent).join('/')}`;
      const res = await fetch(rawUrl, {
        headers: { 'User-Agent': 'groundwork-codebase-assistant' },
      });
      if (!res.ok) return;
      const content = await res.text();
      const language = classifyLanguage(filePath);
      if (!language) return;
      files.push({
        path: filePath,
        language,
        sourceType: classifySourceType(filePath),
        content,
        lineCount: content.split('\n').length,
      });
    }),
  );

  files.sort((a, b) => a.path.localeCompare(b.path));

  const firstCodeFile = files.find((f) => f.sourceType === 'code');
  const firstDocFile = files.find((f) => f.sourceType === 'docs');
  const evalQuestions: EvalQuestion[] = [];

  if (firstCodeFile) {
    evalQuestions.push({
      id: `${owner}-${repo}-eval-1`,
      repoId: `gh:${owner}/${repo}`,
      question: `What are the primary exported functions, classes, or interfaces in ${firstCodeFile.path}, and how do they interact with their imports?`,
      category: 'architecture',
      expectedTargets: [
        {
          filePath: firstCodeFile.path,
          startLine: 1,
          endLine: Math.min(40, firstCodeFile.lineCount),
          sourceType: 'code',
          description: `Primary definitions and imports in ${firstCodeFile.path}`,
        },
        ...(firstDocFile
          ? [
              {
                filePath: firstDocFile.path,
                startLine: 1,
                endLine: Math.min(35, firstDocFile.lineCount),
                sourceType: 'docs' as SourceType,
                description: `Project overview in ${firstDocFile.path}`,
              },
            ]
          : []),
      ],
    });
  }

  return {
    id: `gh:${owner}/${repo}`,
    name: `${owner}/${repo}`,
    description: meta.description || `Public GitHub repository ${owner}/${repo} (branch ${branch})`,
    origin: 'github',
    files,
    evalQuestions,
  };
}
