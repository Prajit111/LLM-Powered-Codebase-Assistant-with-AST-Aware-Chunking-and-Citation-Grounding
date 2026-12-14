import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer as createViteServer } from 'vite';
import { buildAstChunks, buildFixedChunks } from './server/astChunker.ts';
import { runCodebaseAssistant, runEvaluationQuestion } from './server/agentEngine.ts';
import { loadPublicGitHubRepo } from './server/githubLoader.ts';
import { BUNDLED_REPOS, type BundledRepo } from './server/sampleRepos.ts';
import type { CodeChunk, ContextBudgetConfig, RepoSummary, SourceType } from './src/types.ts';

interface IndexedRepo {
  repo: BundledRepo;
  astChunks: CodeChunk[];
  fixedChunks: CodeChunk[];
}

const repoStore = new Map<string, IndexedRepo>();

function indexRepo(repo: BundledRepo): IndexedRepo {
  const astChunks = buildAstChunks(repo.files);
  const fixedChunks = buildFixedChunks(repo.files, astChunks);
  const indexed = { repo, astChunks, fixedChunks };
  repoStore.set(repo.id, indexed);
  return indexed;
}

for (const repo of Object.values(BUNDLED_REPOS)) {
  indexRepo(repo);
}

function toRepoSummary(indexed: IndexedRepo): RepoSummary {
  const { repo, astChunks, fixedChunks } = indexed;
  const sourceCounts: Record<SourceType, number> = {
    code: 0,
    docs: 0,
    logs: 0,
    test: 0,
  };
  let totalLines = 0;
  for (const f of repo.files) {
    sourceCounts[f.sourceType] += 1;
    totalLines += f.lineCount;
  }

  return {
    id: repo.id,
    name: repo.name,
    description: repo.description,
    origin: repo.origin,
    fileCount: repo.files.length,
    totalLines,
    astChunkCount: astChunks.length,
    fixedChunkCount: fixedChunks.length,
    brokenFixedChunks: fixedChunks.filter((c) => !c.isIntactBoundary).length,
    sourceCounts,
    files: repo.files.map((f) => ({
      path: f.path,
      sourceType: f.sourceType,
      language: f.language,
      lineCount: f.lineCount,
    })),
    evalQuestions: repo.evalQuestions,
  };
}

function normalizeBudget(raw: Partial<ContextBudgetConfig> | undefined): ContextBudgetConfig {
  const totalTokenBudget = Math.min(24000, Math.max(800, Number(raw?.totalTokenBudget ?? 4200)));
  const strategy = raw?.strategy === 'fixed' ? 'fixed' : 'ast';
  const validSources: SourceType[] = ['code', 'docs', 'logs', 'test'];
  const enabledSources = Array.isArray(raw?.enabledSources)
    ? raw.enabledSources.filter((s): s is SourceType => validSources.includes(s as SourceType))
    : validSources;

  const sourceWeights: Record<SourceType, number> = {
    code: Number(raw?.sourceWeights?.code ?? 1.2),
    docs: Number(raw?.sourceWeights?.docs ?? 1.1),
    logs: Number(raw?.sourceWeights?.logs ?? 1.25),
    test: Number(raw?.sourceWeights?.test ?? 1.0),
  };

  return {
    totalTokenBudget,
    strategy,
    enabledSources: enabledSources.length > 0 ? enabledSources : validSources,
    sourceWeights,
  };
}

async function startServer(): Promise<void> {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/repos', (_req, res) => {
    const list = Array.from(repoStore.values()).map(toRepoSummary);
    res.json({ repos: list });
  });

  app.post('/api/repos/github', async (req, res) => {
    try {
      const slug = typeof req.body?.repo === 'string' ? req.body.repo : '';
      const loaded = await loadPublicGitHubRepo(slug);
      const indexed = indexRepo(loaded);
      res.json({ repo: toRepoSummary(indexed) });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to load GitHub repository.';
      res.status(400).json({ error: message });
    }
  });

  app.get('/api/repos/:repoId/file', (req, res) => {
    const repoId = decodeURIComponent(req.params.repoId);
    const filePath = typeof req.query.path === 'string' ? req.query.path : '';
    const indexed = repoStore.get(repoId);
    if (!indexed) {
      res.status(404).json({ error: `Repository "${repoId}" not found.` });
      return;
    }
    const file = indexed.repo.files.find((f) => f.path === filePath);
    if (!file) {
      res.status(404).json({ error: `File "${filePath}" not found.` });
      return;
    }
    res.json({
      file,
      astChunks: indexed.astChunks.filter((c) => c.filePath === file.path),
      fixedChunks: indexed.fixedChunks.filter((c) => c.filePath === file.path),
    });
  });

  app.get('/api/repos/:repoId/chunks', (req, res) => {
    const repoId = decodeURIComponent(req.params.repoId);
    const indexed = repoStore.get(repoId);
    if (!indexed) {
      res.status(404).json({ error: `Repository "${repoId}" not found.` });
      return;
    }
    const filePath = typeof req.query.path === 'string' ? req.query.path : null;
    res.json({
      astChunks: filePath
        ? indexed.astChunks.filter((c) => c.filePath === filePath)
        : indexed.astChunks,
      fixedChunks: filePath
        ? indexed.fixedChunks.filter((c) => c.filePath === filePath)
        : indexed.fixedChunks,
    });
  });

  app.post('/api/assistant/ask', async (req, res) => {
    try {
      const repoId = typeof req.body?.repoId === 'string' ? req.body.repoId : 'chronos-queue';
      const query = typeof req.body?.query === 'string' ? req.body.query.trim() : '';
      if (!query) {
        res.status(400).json({ error: 'Question query cannot be empty.' });
        return;
      }

      const indexed = repoStore.get(repoId);
      if (!indexed) {
        res.status(404).json({ error: `Repository "${repoId}" not found.` });
        return;
      }

      const budget = normalizeBudget(req.body?.budget);
      const chunks = budget.strategy === 'fixed' ? indexed.fixedChunks : indexed.astChunks;

      const result = await runCodebaseAssistant({
        query,
        files: indexed.repo.files,
        chunks,
        budget,
      });

      res.json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Assistant request failed.';
      const status =
        message.includes('API_KEY') || message.includes('GEMINI_API_KEY')
          ? 400
          : message.includes('RESOURCE_EXHAUSTED') || message.includes('429')
            ? 429
            : 500;
      res.status(status).json({ error: message });
    }
  });

  app.post('/api/eval/run', async (req, res) => {
    try {
      const repoId = typeof req.body?.repoId === 'string' ? req.body.repoId : 'chronos-queue';
      const questionId = typeof req.body?.questionId === 'string' ? req.body.questionId : null;
      const indexed = repoStore.get(repoId);
      if (!indexed) {
        res.status(404).json({ error: `Repository "${repoId}" not found.` });
        return;
      }

      const budget = normalizeBudget(req.body?.budget);
      const chunks = budget.strategy === 'fixed' ? indexed.fixedChunks : indexed.astChunks;

      const questionsToRun = questionId
        ? indexed.repo.evalQuestions.filter((q) => q.id === questionId)
        : indexed.repo.evalQuestions;

      if (questionsToRun.length === 0) {
        res.status(404).json({ error: 'No matching evaluation questions found.' });
        return;
      }

      const results = [];
      for (const question of questionsToRun) {
        const result = await runEvaluationQuestion({
          question,
          files: indexed.repo.files,
          chunks,
          budget,
        });
        results.push(result);
      }

      res.json({ results, strategy: budget.strategy });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Evaluation run failed.';
      const status =
        message.includes('API_KEY') || message.includes('GEMINI_API_KEY')
          ? 400
          : message.includes('RESOURCE_EXHAUSTED') || message.includes('429')
            ? 429
            : 500;
      res.status(status).json({ error: message });
    }
  });

  const __dirname = path.dirname(fileURLToPath(import.meta.url));

  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const port = Number(process.env.PORT || 3000);
  app.listen(port, '0.0.0.0', () => {
    console.log(`Groundwork server running on http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
