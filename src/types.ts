export type SourceType = 'code' | 'docs' | 'logs' | 'test';

export type ChunkingStrategy = 'ast' | 'fixed';

export interface RepoFile {
  path: string;
  language: 'typescript' | 'markdown' | 'log' | 'json';
  sourceType: SourceType;
  content: string;
  lineCount: number;
}

export interface CodeChunk {
  id: string;
  filePath: string;
  sourceType: SourceType;
  strategy: ChunkingStrategy;
  nodeKind: string;
  symbolName: string;
  parentSymbol?: string;
  startLine: number;
  endLine: number;
  tokenCount: number;
  importsHeader?: string;
  calls?: string[];
  isIntactBoundary: boolean;
  boundaryNote: string;
  content: string;
}

export interface ContextBudgetConfig {
  totalTokenBudget: number;
  strategy: ChunkingStrategy;
  enabledSources: SourceType[];
  sourceWeights: Record<SourceType, number>;
}

export interface ContextLedgerEntry {
  chunkId: string;
  filePath: string;
  sourceType: SourceType;
  symbolName: string;
  startLine: number;
  endLine: number;
  tokenCount: number;
  relevanceScore: number;
  status: 'admitted' | 'evicted_budget' | 'filtered_source';
  reason: string;
  wasCited: boolean;
}

export interface AgentTraceStep {
  stepIndex: number;
  timestampMs: number;
  durationMs: number;
  phase: 'retrieval_plan' | 'tool_call' | 'tool_result' | 'budget_allocation' | 'synthesis' | 'citation_verification';
  title: string;
  detail: string;
  toolName?: string;
  toolArgs?: Record<string, unknown>;
  tokensDelta?: number;
  chunkIds?: string[];
}

export interface VerifiedCitation {
  id: string;
  filePath: string;
  startLine: number;
  endLine: number;
  chunkId?: string;
  sourceType: SourceType;
  claimExcerpt: string;
  quotedSnippet: string;
  status: 'verified' | 'line_drift' | 'unsupported';
  verificationNote: string;
}

export interface AssistantResponse {
  query: string;
  answerMarkdown: string;
  citations: VerifiedCitation[];
  trace: AgentTraceStep[];
  contextLedger: ContextLedgerEntry[];
  budgetSummary: {
    totalBudget: number;
    tokensUsedInContext: number;
    tokensEvicted: number;
    promptTokensActual: number;
    outputTokensActual: number;
    chunksRetrieved: number;
    chunksAdmitted: number;
    chunksCited: number;
  };
  durationMs: number;
}

export interface ExpectedCitationTarget {
  filePath: string;
  startLine: number;
  endLine: number;
  sourceType: SourceType;
  description: string;
}

export interface EvalQuestion {
  id: string;
  repoId: string;
  question: string;
  category: 'bug_root_cause' | 'architecture' | 'cross_file_flow' | 'test_coverage';
  expectedTargets: ExpectedCitationTarget[];
}

export interface EvalQuestionResult {
  questionId: string;
  question: string;
  category: string;
  strategy: ChunkingStrategy;
  retrievalRecall: number;
  citationPrecision: number;
  f1Score: number;
  matchedTargets: number;
  totalTargets: number;
  verifiedCitationsCount: number;
  totalCitationsCount: number;
  tokensUsed: number;
  durationMs: number;
  response: AssistantResponse;
  targetBreakdown: {
    target: ExpectedCitationTarget;
    retrieved: boolean;
    cited: boolean;
  }[];
}

export interface RepoSummary {
  id: string;
  name: string;
  description: string;
  origin: 'bundled' | 'github';
  fileCount: number;
  totalLines: number;
  astChunkCount: number;
  fixedChunkCount: number;
  brokenFixedChunks: number;
  sourceCounts: Record<SourceType, number>;
  files: {
    path: string;
    sourceType: SourceType;
    language: RepoFile['language'];
    lineCount: number;
  }[];
  evalQuestions: EvalQuestion[];
}
