import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  FileCode2,
  FileText,
  FlaskConical,
  FolderGit2,
  Loader2,
  Send,
  SlidersHorizontal,
  Terminal,
  XCircle,
} from 'lucide-react';
import { AgentTraceView } from './components/AgentTraceView.tsx';
import { ChunkInspectorView } from './components/ChunkInspectorView.tsx';
import { CodeViewer } from './components/CodeViewer.tsx';
import { EvaluationView } from './components/EvaluationView.tsx';
import { GitHubRepoModal } from './components/GitHubRepoModal.tsx';
import { MarkdownWithCitations } from './components/MarkdownWithCitations.tsx';
import type {
  AssistantResponse,
  CodeChunk,
  ContextBudgetConfig,
  EvalQuestionResult,
  RepoFile,
  RepoSummary,
  SourceType,
  VerifiedCitation,
} from './types.ts';

type WorkspaceTab = 'assistant' | 'chunks' | 'trace' | 'evaluation';

const SOURCE_TYPES: Array<{ id: SourceType; label: string }> = [
  { id: 'code', label: 'Code' },
  { id: 'docs', label: 'Docs' },
  { id: 'logs', label: 'Logs' },
  { id: 'test', label: 'Tests' },
];

function getSourceIcon(sourceType: SourceType) {
  switch (sourceType) {
    case 'code':
      return <FileCode2 className="w-3.5 h-3.5 text-slate-500 shrink-0" />;
    case 'docs':
      return <FileText className="w-3.5 h-3.5 text-slate-500 shrink-0" />;
    case 'logs':
      return <Terminal className="w-3.5 h-3.5 text-slate-500 shrink-0" />;
    case 'test':
      return <FlaskConical className="w-3.5 h-3.5 text-slate-500 shrink-0" />;
  }
}

export default function App() {
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('assistant');
  const [repos, setRepos] = useState<RepoSummary[]>([]);
  const [activeRepoId, setActiveRepoId] = useState<string>('chronos-queue');
  const [loadingRepos, setLoadingRepos] = useState(true);
  const [repoModalOpen, setRepoModalOpen] = useState(false);

  // Active file & chunk state
  const [selectedFilePath, setSelectedFilePath] = useState<string>('');
  const [activeFile, setActiveFile] = useState<RepoFile | null>(null);
  const [fileAstChunks, setFileAstChunks] = useState<CodeChunk[]>([]);
  const [fileFixedChunks, setFileFixedChunks] = useState<CodeChunk[]>([]);
  const [loadingFile, setLoadingFile] = useState(false);
  const [sourceFilter, setSourceFilter] = useState<SourceType | 'all'>('all');
  const [selectedChunk, setSelectedChunk] = useState<CodeChunk | null>(null);

  // Highlight state in CodeViewer
  const [codeHighlight, setCodeHighlight] = useState<{
    startLine: number;
    endLine: number;
    status?: 'verified' | 'line_drift' | 'unsupported' | 'neutral';
    label?: string;
  } | null>(null);

  // Context Window Budget Configuration
  const [budget, setBudget] = useState<ContextBudgetConfig>({
    totalTokenBudget: 4200,
    strategy: 'ast',
    enabledSources: ['code', 'docs', 'logs', 'test'],
    sourceWeights: {
      code: 1.2,
      docs: 1.1,
      logs: 1.25,
      test: 1.0,
    },
  });

  // Assistant Q&A state
  const [query, setQuery] = useState('');
  const [asking, setAsking] = useState(false);
  const [askError, setAskError] = useState<string | null>(null);
  const [assistantResponse, setAssistantResponse] = useState<AssistantResponse | null>(null);

  // Evaluation state (per repo)
  const [evalAstByRepo, setEvalAstByRepo] = useState<Record<string, EvalQuestionResult[]>>({});
  const [evalFixedByRepo, setEvalFixedByRepo] = useState<Record<string, EvalQuestionResult[]>>({});
  const [evalRunningMode, setEvalRunningMode] = useState<'idle' | 'ast' | 'fixed' | 'compare'>('idle');
  const [evalError, setEvalError] = useState<string | null>(null);

  const activeRepo = useMemo(
    () => repos.find((r) => r.id === activeRepoId) ?? repos[0] ?? null,
    [repos, activeRepoId],
  );

  const fetchRepos = useCallback(async () => {
    setLoadingRepos(true);
    try {
      const res = await fetch('/api/repos');
      const data = (await res.json()) as { repos: RepoSummary[] };
      setRepos(data.repos);
      if (data.repos.length > 0) {
        const firstRepo = data.repos.find((r) => r.id === activeRepoId) ?? data.repos[0];
        setActiveRepoId(firstRepo.id);
        if (firstRepo.files.length > 0 && !selectedFilePath) {
          setSelectedFilePath(firstRepo.files[0].path);
        }
      }
    } finally {
      setLoadingRepos(false);
    }
  }, [activeRepoId, selectedFilePath]);

  useEffect(() => {
    void fetchRepos();
  }, []);

  const loadFileDetails = useCallback(async (repoId: string, filePath: string) => {
    if (!repoId || !filePath) return;
    setLoadingFile(true);
    try {
      const res = await fetch(
        `/api/repos/${encodeURIComponent(repoId)}/file?path=${encodeURIComponent(filePath)}`,
      );
      if (!res.ok) return;
      const data = (await res.json()) as {
        file: RepoFile;
        astChunks: CodeChunk[];
        fixedChunks: CodeChunk[];
      };
      setActiveFile(data.file);
      setFileAstChunks(data.astChunks);
      setFileFixedChunks(data.fixedChunks);
      setSelectedChunk(data.astChunks[0] ?? null);
    } finally {
      setLoadingFile(false);
    }
  }, []);

  useEffect(() => {
    if (activeRepo && selectedFilePath) {
      const existsInRepo = activeRepo.files.some((f) => f.path === selectedFilePath);
      const targetPath = existsInRepo ? selectedFilePath : activeRepo.files[0]?.path;
      if (targetPath) {
        if (targetPath !== selectedFilePath) {
          setSelectedFilePath(targetPath);
        }
        void loadFileDetails(activeRepo.id, targetPath);
      }
    }
  }, [activeRepo, selectedFilePath, loadFileDetails]);

  const handleSelectRepo = (nextId: string) => {
    setActiveRepoId(nextId);
    const repo = repos.find((r) => r.id === nextId);
    const firstFile = repo?.files[0]?.path ?? '';
    setSelectedFilePath(firstFile);
    setCodeHighlight(null);
    setAssistantResponse(null);
    setAskError(null);
    setQuery('');
  };

  const handleLoadGitHubRepo = async (slug: string) => {
    const res = await fetch('/api/repos/github', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repo: slug }),
    });
    const data = (await res.json()) as { repo?: RepoSummary; error?: string };
    if (!res.ok || !data.repo) {
      throw new Error(data.error || 'Failed to index GitHub repository.');
    }
    const newRepo = data.repo;
    setRepos((prev) => [...prev.filter((r) => r.id !== newRepo.id), newRepo]);
    setActiveRepoId(newRepo.id);
    setSelectedFilePath(newRepo.files[0]?.path ?? '');
    setAssistantResponse(null);
    setCodeHighlight(null);
    setAskError(null);
  };

  const jumpToFileAndLines = useCallback(
    async (
      filePath: string,
      startLine: number,
      endLine: number,
      status: 'verified' | 'line_drift' | 'unsupported' | 'neutral' = 'neutral',
      label?: string,
    ) => {
      if (!activeRepo) return;
      if (filePath !== selectedFilePath) {
        setSelectedFilePath(filePath);
        await loadFileDetails(activeRepo.id, filePath);
      }
      setCodeHighlight({ startLine, endLine, status, label });
    },
    [activeRepo, selectedFilePath, loadFileDetails],
  );

  const handleSelectCitation = (citation: VerifiedCitation) => {
    void jumpToFileAndLines(
      citation.filePath,
      citation.startLine,
      citation.endLine,
      citation.status,
      citation.claimExcerpt,
    );
  };

  const handleAsk = async (questionOverride?: string) => {
    const q = (questionOverride ?? query).trim();
    if (!q || asking || !activeRepo) return;
    if (questionOverride) setQuery(questionOverride);

    setAsking(true);
    setAskError(null);
    try {
      const res = await fetch('/api/assistant/ask', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          repoId: activeRepo.id,
          query: q,
          budget,
        }),
      });
      const data = (await res.json()) as AssistantResponse & { error?: string };
      if (!res.ok) {
        throw new Error(data.error || `Request failed (${res.status})`);
      }
      setAssistantResponse(data);
      if (data.citations.length > 0) {
        handleSelectCitation(data.citations[0]);
      }
    } catch (err) {
      setAskError(err instanceof Error ? err.message : 'Assistant request failed.');
    } finally {
      setAsking(false);
    }
  };

  const handleRunEval = async (mode: 'ast' | 'fixed' | 'compare', questionId?: string) => {
    if (!activeRepo || evalRunningMode !== 'idle') return;
    setEvalRunningMode(mode);
    setEvalError(null);

    const runSingleMode = async (strategy: 'ast' | 'fixed') => {
      const res = await fetch('/api/eval/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          repoId: activeRepo.id,
          questionId,
          budget: { ...budget, strategy },
        }),
      });
      const data = (await res.json()) as { results?: EvalQuestionResult[]; error?: string };
      if (!res.ok || !data.results) {
        throw new Error(data.error || `Evaluation failed (${res.status})`);
      }
      const setter = strategy === 'ast' ? setEvalAstByRepo : setEvalFixedByRepo;
      setter((prev) => {
        const existing = prev[activeRepo.id] ?? [];
        if (!questionId) {
          return { ...prev, [activeRepo.id]: data.results! };
        }
        const merged = [...existing.filter((r) => r.questionId !== questionId), ...data.results!];
        return { ...prev, [activeRepo.id]: merged };
      });
    };

    try {
      if (mode === 'compare') {
        await runSingleMode('ast');
        await runSingleMode('fixed');
      } else {
        await runSingleMode(mode);
      }
    } catch (err) {
      setEvalError(err instanceof Error ? err.message : 'Evaluation run failed.');
    } finally {
      setEvalRunningMode('idle');
    }
  };

  const toggleSourceEnabled = (source: SourceType) => {
    setBudget((prev) => {
      const exists = prev.enabledSources.includes(source);
      const next = exists
        ? prev.enabledSources.filter((s) => s !== source)
        : [...prev.enabledSources, source];
      if (next.length === 0) return prev;
      return { ...prev, enabledSources: next };
    });
  };

  const filteredFiles = useMemo(() => {
    if (!activeRepo) return [];
    if (sourceFilter === 'all') return activeRepo.files;
    return activeRepo.files.filter((f) => f.sourceType === sourceFilter);
  }, [activeRepo, sourceFilter]);

  return (
    <div className="h-screen w-screen flex flex-col bg-slate-50 text-slate-900 overflow-hidden">
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="h-14 bg-white border-b border-slate-200 px-6 flex items-center justify-between gap-8 shrink-0">
        {/* Zone 1: Single-line Brand Wordmark */}
        <div className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
          Groundwork
        </div>

        {/* Zone 2: 4 Single-line Navigation Links */}
        <nav className="flex items-center gap-7 h-full overflow-x-auto">
          {(
            [
              { id: 'assistant', label: 'Assistant' },
              { id: 'chunks', label: 'AST Chunks' },
              { id: 'trace', label: 'Agent Trace' },
              { id: 'evaluation', label: 'Evaluation' },
            ] as const
          ).map((tab) => {
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`h-full inline-flex items-center text-sm font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  isActive
                    ? 'border-blue-600 text-slate-900'
                    : 'border-transparent text-slate-500 hover:text-slate-900'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: 1 Primary Action Button */}
        <div className="shrink-0">
          <button
            type="button"
            onClick={() => setRepoModalOpen(true)}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <FolderGit2 className="w-3.5 h-3.5" />
            Load GitHub Repo
          </button>
        </div>
      </header>

      {/* Main Workspace: Left Sidebar + Primary Viewport */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* Left Sidebar */}
        <aside className="w-72 bg-white border-r border-slate-200 flex flex-col min-h-0 shrink-0">
          {/* Repository Switcher */}
          <div className="p-4 border-b border-slate-200 space-y-2.5 shrink-0">
            <label htmlFor="repo-select" className="block text-xs font-semibold text-slate-700">
              Active Codebase
            </label>
            <select
              id="repo-select"
              value={activeRepoId}
              onChange={(e) => handleSelectRepo(e.target.value)}
              disabled={loadingRepos}
              className="w-full px-3 py-2 text-xs font-mono font-medium bg-slate-50 border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600 cursor-pointer"
            >
              {repos.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name} ({r.origin === 'github' ? 'GitHub' : 'Sample'})
                </option>
              ))}
            </select>

            {activeRepo && (
              <div className="space-y-1">
                <p className="text-xs text-slate-500 leading-relaxed">{activeRepo.description}</p>
                <div className="text-[11px] text-slate-500 tabular-nums">
                  {activeRepo.fileCount} files · {activeRepo.totalLines} lines · {activeRepo.astChunkCount} AST chunks
                </div>
              </div>
            )}
          </div>

          {/* Context Budget & Chunking Strategy */}
          <div className="p-4 border-b border-slate-200 space-y-3.5 shrink-0">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700">
                <SlidersHorizontal className="w-3.5 h-3.5 text-slate-500" />
                Context Budget Policy
              </div>
              <span className="font-mono text-xs font-semibold text-blue-700 tabular-nums">
                {budget.totalTokenBudget.toLocaleString()}t
              </span>
            </div>

            {/* Chunking Strategy Toggle */}
            <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-lg">
              <button
                type="button"
                onClick={() => setBudget((p) => ({ ...p, strategy: 'ast' }))}
                className={`py-1.5 px-2 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                  budget.strategy === 'ast'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                AST-Aware
              </button>
              <button
                type="button"
                onClick={() => setBudget((p) => ({ ...p, strategy: 'fixed' }))}
                className={`py-1.5 px-2 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                  budget.strategy === 'fixed'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Fixed-Size
              </button>
            </div>

            {/* Token Budget Range */}
            <div>
              <input
                type="range"
                min={1200}
                max={12000}
                step={400}
                value={budget.totalTokenBudget}
                onChange={(e) =>
                  setBudget((p) => ({ ...p, totalTokenBudget: Number(e.target.value) }))
                }
                aria-label="Context token budget"
                className="w-full accent-blue-600 cursor-pointer"
              />
              <div className="flex justify-between text-[11px] text-slate-400 tabular-nums mt-0.5">
                <span>1,200</span>
                <span>6,000</span>
                <span>12,000</span>
              </div>
            </div>

            {/* Multi-Source Toggles */}
            <div className="grid grid-cols-2 gap-x-3 gap-y-1.5">
              {SOURCE_TYPES.map((st) => {
                const checked = budget.enabledSources.includes(st.id);
                const count = activeRepo?.sourceCounts[st.id] ?? 0;
                return (
                  <label
                    key={st.id}
                    className="flex items-center justify-between text-xs text-slate-700 cursor-pointer select-none"
                  >
                    <span className="flex items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleSourceEnabled(st.id)}
                        className="rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                      />
                      {st.label}
                    </span>
                    <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                      {count}
                    </span>
                  </label>
                );
              })}
            </div>
          </div>

          {/* Multi-Source File Explorer */}
          <div className="flex-1 flex flex-col min-h-0">
            <div className="px-4 py-2.5 border-b border-slate-100 flex items-center justify-between gap-2 shrink-0">
              <span className="text-xs font-semibold text-slate-700">Files</span>
              <div className="flex items-center gap-1">
                {(['all', 'code', 'docs', 'logs', 'test'] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setSourceFilter(f)}
                    className={`px-1.5 py-0.5 text-[11px] rounded transition-colors cursor-pointer capitalize ${
                      sourceFilter === f
                        ? 'bg-slate-900 text-white font-medium'
                        : 'text-slate-500 hover:text-slate-900'
                    }`}
                  >
                    {f}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex-1 overflow-auto p-2 space-y-0.5">
              {filteredFiles.map((file) => {
                const isSelected = selectedFilePath === file.path;
                return (
                  <button
                    key={file.path}
                    type="button"
                    onClick={() => {
                      setSelectedFilePath(file.path);
                      setCodeHighlight(null);
                    }}
                    className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md text-left transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-blue-50 text-blue-900 font-medium'
                        : 'text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      {getSourceIcon(file.sourceType)}
                      <span className="font-mono text-xs truncate">{file.path}</span>
                    </span>
                    <span className="font-mono text-[11px] text-slate-400 tabular-nums shrink-0">
                      {file.lineCount}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </aside>

        {/* Primary Content Viewport */}
        <main className="flex-1 p-5 min-w-0 min-h-0 overflow-hidden">
          {activeTab === 'assistant' && (
            <div className="h-full grid grid-cols-1 lg:grid-cols-12 gap-5 min-h-0">
              {/* Left Column: Question Input, Grounded Answer, Citation Audit */}
              <div className="lg:col-span-6 flex flex-col gap-4 min-h-0">
                {/* Query Form */}
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void handleAsk();
                  }}
                  className="bg-white border border-slate-200 rounded-lg p-4 space-y-3 shrink-0"
                >
                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor="assistant-query" className="text-xs font-semibold text-slate-700">
                      Ask about {activeRepo?.name ?? 'repository'}
                    </label>
                    <span className="text-[11px] text-slate-500 tabular-nums">
                      Mode: {budget.strategy === 'ast' ? 'AST-Aware' : 'Fixed-Size'} · Cap {budget.totalTokenBudget.toLocaleString()}t
                    </span>
                  </div>

                  <div className="flex gap-2">
                    <input
                      id="assistant-query"
                      type="text"
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      placeholder="Ask about implementation, error logs, retry logic, or test coverage..."
                      className="flex-1 px-3.5 py-2.5 text-sm bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:bg-white focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                    />
                    <button
                      type="submit"
                      disabled={!query.trim() || asking || !activeRepo}
                      className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
                    >
                      {asking ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Send className="w-3.5 h-3.5" />
                      )}
                      {asking ? 'Tracing...' : 'Ask'}
                    </button>
                  </div>

                  {/* Quick Suggested Benchmark Prompts */}
                  {activeRepo && activeRepo.evalQuestions.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5 pt-1">
                      <span className="text-[11px] text-slate-400 mr-1">Sample prompts:</span>
                      {activeRepo.evalQuestions.slice(0, 3).map((eq, idx) => (
                        <button
                          key={eq.id}
                          type="button"
                          disabled={asking}
                          onClick={() => void handleAsk(eq.question)}
                          className="px-2.5 py-1 text-[11px] text-slate-600 bg-slate-100 hover:bg-slate-200/80 hover:text-slate-900 rounded transition-colors cursor-pointer truncate max-w-[230px]"
                          title={eq.question}
                        >
                          {idx + 1}. {eq.question}
                        </button>
                      ))}
                    </div>
                  )}
                </form>

                {askError && (
                  <div className="p-3.5 bg-red-50 border border-red-200 rounded-lg flex items-start gap-2.5 text-xs text-red-800 shrink-0">
                    <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                    <div>{askError}</div>
                  </div>
                )}

                {/* Answer + Grounding Audit Scroll Region */}
                <div className="flex-1 bg-white border border-slate-200 rounded-lg flex flex-col min-h-0 overflow-hidden">
                  {!assistantResponse && !asking && (
                    <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
                      <FileCode2 className="w-8 h-8 text-slate-300 mb-3" />
                      <h3 className="text-sm font-semibold text-slate-900">
                        Citation-Grounded Codebase Assistant
                      </h3>
                      <p className="text-xs text-slate-500 mt-1.5 max-w-md leading-relaxed">
                        Every answer is built through live tool calls over AST-coherent functions, classes, documentation, incident logs, and tests—with every file-and-line citation programmatically verified.
                      </p>
                    </div>
                  )}

                  {asking && (
                    <div className="p-6 space-y-4">
                      <div className="flex items-center gap-2.5 text-xs font-medium text-blue-700">
                        <Loader2 className="w-4 h-4 animate-spin" />
                        Executing agent retrieval tools, managing context budget, and verifying line citations...
                      </div>
                      <div className="space-y-2.5">
                        <div className="h-4 bg-slate-100 rounded w-3/4 animate-pulse" />
                        <div className="h-4 bg-slate-100 rounded w-full animate-pulse" />
                        <div className="h-4 bg-slate-100 rounded w-5/6 animate-pulse" />
                        <div className="h-4 bg-slate-100 rounded w-2/3 animate-pulse" />
                      </div>
                    </div>
                  )}

                  {assistantResponse && !asking && (
                    <>
                      <div className="px-4 py-2.5 border-b border-slate-200 bg-slate-50/80 flex items-center justify-between gap-3 shrink-0">
                        <div className="text-xs font-medium text-slate-700 tabular-nums">
                          {assistantResponse.budgetSummary.tokensUsedInContext.toLocaleString()} /{' '}
                          {assistantResponse.budgetSummary.totalBudget.toLocaleString()} context tokens{' '}
                          <span className="text-slate-400">·</span>{' '}
                          {assistantResponse.budgetSummary.chunksAdmitted} chunks admitted{' '}
                          <span className="text-slate-400">·</span>{' '}
                          {assistantResponse.budgetSummary.chunksCited} cited
                        </div>
                        <button
                          type="button"
                          onClick={() => setActiveTab('trace')}
                          className="text-xs font-medium text-blue-600 hover:text-blue-800 whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          Inspect Trace ({assistantResponse.trace.length} steps) →
                        </button>
                      </div>

                      <div className="flex-1 overflow-auto p-5 space-y-6">
                        <MarkdownWithCitations
                          markdown={assistantResponse.answerMarkdown}
                          citations={assistantResponse.citations}
                          onSelectCitation={handleSelectCitation}
                        />

                        {/* Citation Verification Audit */}
                        <div className="pt-4 border-t border-slate-200 space-y-2.5">
                          <div className="flex items-center justify-between">
                            <h4 className="text-xs font-semibold text-slate-900">
                              Citation Grounding Verification
                            </h4>
                            <span className="text-xs text-slate-500 tabular-nums">
                              {assistantResponse.citations.filter((c) => c.status === 'verified').length} of{' '}
                              {assistantResponse.citations.length} verified exact
                            </span>
                          </div>

                          <div className="space-y-2">
                            {assistantResponse.citations.map((cit) => (
                              <button
                                key={cit.id}
                                type="button"
                                onClick={() => handleSelectCitation(cit)}
                                className="w-full text-left p-3 border border-slate-200 rounded-lg hover:border-slate-300 hover:bg-slate-50 transition-colors cursor-pointer"
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <span className="font-mono text-xs font-semibold text-blue-700 inline-flex items-center gap-1 tabular-nums">
                                    {cit.filePath}:{cit.startLine}–{cit.endLine}
                                    <ArrowUpRight className="w-3 h-3" />
                                  </span>

                                  {cit.status === 'verified' ? (
                                    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700">
                                      <CheckCircle2 className="w-3.5 h-3.5" />
                                      Verified Grounded
                                    </span>
                                  ) : cit.status === 'line_drift' ? (
                                    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-700">
                                      <AlertTriangle className="w-3.5 h-3.5" />
                                      Line Drift
                                    </span>
                                  ) : (
                                    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-red-700">
                                      <XCircle className="w-3.5 h-3.5" />
                                      Unsupported
                                    </span>
                                  )}
                                </div>

                                <p className="mt-1 text-xs text-slate-700">{cit.claimExcerpt}</p>
                                <p className="mt-1 text-[11px] text-slate-500">{cit.verificationNote}</p>
                              </button>
                            ))}
                          </div>
                        </div>
                      </div>
                    </>
                  )}
                </div>
              </div>

              {/* Right Column: Live Source & Line Citation Inspector */}
              <div className="lg:col-span-6 min-h-0">
                <CodeViewer file={activeFile} highlight={codeHighlight} loading={loadingFile} />
              </div>
            </div>
          )}

          {activeTab === 'chunks' && (
            <ChunkInspectorView
              file={activeFile}
              astChunks={fileAstChunks}
              fixedChunks={fileFixedChunks}
              selectedChunk={selectedChunk}
              onSelectChunk={setSelectedChunk}
              repoAstCount={activeRepo?.astChunkCount ?? 0}
              repoFixedCount={activeRepo?.fixedChunkCount ?? 0}
              repoBrokenFixedCount={activeRepo?.brokenFixedChunks ?? 0}
            />
          )}

          {activeTab === 'trace' && (
            <AgentTraceView
              response={assistantResponse}
              onJumpToLine={(filePath, startLine, endLine) => {
                setActiveTab('assistant');
                void jumpToFileAndLines(filePath, startLine, endLine, 'neutral');
              }}
            />
          )}

          {activeTab === 'evaluation' && (
            <div className="h-full flex flex-col gap-3 min-h-0">
              {evalError && (
                <div className="p-3 bg-red-50 border border-red-200 rounded-lg flex items-center gap-2 text-xs text-red-800 shrink-0">
                  <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
                  <span>{evalError}</span>
                </div>
              )}
              <div className="flex-1 min-h-0">
                <EvaluationView
                  repoId={activeRepo?.id ?? 'chronos-queue'}
                  questions={activeRepo?.evalQuestions ?? []}
                  currentStrategy={budget.strategy}
                  resultsAst={evalAstByRepo[activeRepo?.id ?? ''] ?? []}
                  resultsFixed={evalFixedByRepo[activeRepo?.id ?? ''] ?? []}
                  runningMode={evalRunningMode}
                  onRunEval={handleRunEval}
                  onInspectTrace={(resp) => {
                    setAssistantResponse(resp);
                    setActiveTab('trace');
                  }}
                  onJumpToLine={(filePath, startLine, endLine) => {
                    setActiveTab('assistant');
                    void jumpToFileAndLines(filePath, startLine, endLine, 'neutral');
                  }}
                />
              </div>
            </div>
          )}
        </main>
      </div>

      <GitHubRepoModal
        open={repoModalOpen}
        onClose={() => setRepoModalOpen(false)}
        onLoadRepo={handleLoadGitHubRepo}
      />
    </div>
  );
}
