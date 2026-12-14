import {
  GoogleGenAI,
  ThinkingLevel,
  Type,
  type Content,
  type FunctionDeclaration,
  type GenerateContentResponse,
} from '@google/genai';
import { estimateTokens } from './astChunker.ts';
import type {
  AgentTraceStep,
  AssistantResponse,
  CodeChunk,
  ContextBudgetConfig,
  ContextLedgerEntry,
  EvalQuestion,
  EvalQuestionResult,
  RepoFile,
  SourceType,
  VerifiedCitation,
} from '../src/types.ts';

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error(
      'GEMINI_API_KEY is not configured. Please add your Gemini API key in Settings > Secrets.',
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function tokenizeQuery(text: string): string[] {
  return Array.from(
    new Set(
      text
        .toLowerCase()
        .split(/[^a-z0-9_.-]+/)
        .map((t) => t.trim())
        .filter((t) => t.length >= 2),
    ),
  );
}

function scoreChunkRelevance(
  chunk: CodeChunk,
  queryTokens: string[],
  sourceWeights: Record<SourceType, number>,
): number {
  const haystack = `${chunk.filePath} ${chunk.symbolName} ${chunk.parentSymbol ?? ''} ${chunk.content}`.toLowerCase();
  let matchWeight = 0;
  for (const token of queryTokens) {
    if (chunk.symbolName.toLowerCase().includes(token)) {
      matchWeight += 4.5;
    } else if (chunk.filePath.toLowerCase().includes(token)) {
      matchWeight += 3.0;
    } else if (haystack.includes(token)) {
      matchWeight += 1.5;
    }
  }
  // Slight bonus for intact AST boundaries & multi-source diversity
  const boundaryBonus = chunk.isIntactBoundary ? 1.15 : 0.9;
  const sourceMultiplier = sourceWeights[chunk.sourceType] ?? 1.0;
  return Number((matchWeight * boundaryBonus * sourceMultiplier).toFixed(2));
}

function formatLinesWithNumbers(content: string, startLine: number): string {
  const lines = content.split('\n');
  return lines.map((line, i) => `${String(startLine + i).padStart(4, ' ')} | ${line}`).join('\n');
}

function rangesOverlap(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart <= bEnd && bStart <= aEnd;
}

const TOOL_DECLARATIONS: FunctionDeclaration[] = [
  {
    name: 'search_chunks',
    description:
      'Search indexed repository chunks (code, docs, error logs, or tests) matching a query. Returns ranked chunk IDs, symbol names, line spans, and token costs.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: {
          type: Type.STRING,
          description: 'Keywords, symbol names, error messages, or file hints to search for.',
        },
        sourceTypes: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'Optional filter among: code, docs, logs, test.',
        },
        maxResults: {
          type: Type.INTEGER,
          description: 'Max chunks to return (default 8, max 12).',
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'admit_chunks_to_context',
    description:
      'Load full line-numbered content for specific chunk IDs into the active context window, subject to the token budget.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        chunkIds: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'List of chunk IDs returned by search_chunks.',
        },
      },
      required: ['chunkIds'],
    },
  },
  {
    name: 'find_symbol_references',
    description:
      'Find all files and line numbers where a given function, class, type, or error class is defined or referenced.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        symbolName: {
          type: Type.STRING,
          description: 'Exact or partial identifier name to trace across files.',
        },
      },
      required: ['symbolName'],
    },
  },
  {
    name: 'inspect_file_lines',
    description:
      'Read an exact line range from a specific repository file to verify line numbers before citing.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        filePath: { type: Type.STRING, description: 'Repository-relative path.' },
        startLine: { type: Type.INTEGER, description: '1-indexed start line.' },
        endLine: { type: Type.INTEGER, description: '1-indexed end line.' },
      },
      required: ['filePath', 'startLine', 'endLine'],
    },
  },
];

export async function runCodebaseAssistant(params: {
  query: string;
  files: RepoFile[];
  chunks: CodeChunk[];
  budget: ContextBudgetConfig;
}): Promise<AssistantResponse> {
  const startedAt = Date.now();
  const ai = getGeminiClient();
  const { query, files, chunks, budget } = params;

  const trace: AgentTraceStep[] = [];
  const ledgerMap = new Map<string, ContextLedgerEntry>();
  const admittedChunks = new Map<string, CodeChunk>();
  let tokensUsedInContext = 0;
  let tokensEvicted = 0;
  let promptTokensActual = 0;
  let outputTokensActual = 0;

  const enabledSet = new Set<SourceType>(
    budget.enabledSources.length > 0 ? budget.enabledSources : ['code', 'docs', 'logs', 'test'],
  );

  const addTrace = (step: Omit<AgentTraceStep, 'stepIndex' | 'timestampMs'>): void => {
    trace.push({
      stepIndex: trace.length + 1,
      timestampMs: Date.now() - startedAt,
      ...step,
    });
  };

  addTrace({
    phase: 'retrieval_plan',
    title: 'Initialize Context Budget & Strategy',
    detail: `Strategy: ${budget.strategy.toUpperCase()} · Budget: ${budget.totalTokenBudget.toLocaleString()} tokens · Sources: ${Array.from(enabledSet).join(', ')}`,
    durationMs: 0,
  });

  // Helper to admit chunks with strict token budget accounting
  const admitChunkList = (
    requestedIds: string[],
    scoresById: Map<string, number>,
  ): { admitted: Array<{ id: string; filePath: string; startLine: number; endLine: number; content: string }>; rejected: string[] } => {
    const admitted: Array<{ id: string; filePath: string; startLine: number; endLine: number; content: string }> = [];
    const rejected: string[] = [];

    for (const id of requestedIds) {
      const chunk = chunks.find((c) => c.id === id);
      if (!chunk) {
        rejected.push(`${id} (not found)`);
        continue;
      }
      if (!enabledSet.has(chunk.sourceType)) {
        ledgerMap.set(chunk.id, {
          chunkId: chunk.id,
          filePath: chunk.filePath,
          sourceType: chunk.sourceType,
          symbolName: chunk.symbolName,
          startLine: chunk.startLine,
          endLine: chunk.endLine,
          tokenCount: chunk.tokenCount,
          relevanceScore: scoresById.get(chunk.id) ?? 0,
          status: 'filtered_source',
          reason: `Source type "${chunk.sourceType}" disabled in budget policy`,
          wasCited: false,
        });
        rejected.push(`${id} (source disabled)`);
        continue;
      }

      if (admittedChunks.has(chunk.id)) {
        const headerPrefix =
          chunk.strategy === 'ast' && chunk.importsHeader
            ? `// Pinned AST imports context:\n${chunk.importsHeader}\n\n`
            : '';
        admitted.push({
          id: chunk.id,
          filePath: chunk.filePath,
          startLine: chunk.startLine,
          endLine: chunk.endLine,
          content: `${headerPrefix}${formatLinesWithNumbers(chunk.content, chunk.startLine)}`,
        });
        continue;
      }

      const headerTokens =
        chunk.strategy === 'ast' && chunk.importsHeader ? estimateTokens(chunk.importsHeader) : 0;
      const effectiveCost = chunk.tokenCount + Math.min(headerTokens, 45);

      if (tokensUsedInContext + effectiveCost > budget.totalTokenBudget) {
        tokensEvicted += effectiveCost;
        ledgerMap.set(chunk.id, {
          chunkId: chunk.id,
          filePath: chunk.filePath,
          sourceType: chunk.sourceType,
          symbolName: chunk.symbolName,
          startLine: chunk.startLine,
          endLine: chunk.endLine,
          tokenCount: effectiveCost,
          relevanceScore: scoresById.get(chunk.id) ?? 0,
          status: 'evicted_budget',
          reason: `Would exceed ${budget.totalTokenBudget} token cap (${tokensUsedInContext} + ${effectiveCost})`,
          wasCited: false,
        });
        rejected.push(`${id} (budget exceeded: +${effectiveCost}t)`);
        continue;
      }

      tokensUsedInContext += effectiveCost;
      admittedChunks.set(chunk.id, chunk);
      ledgerMap.set(chunk.id, {
        chunkId: chunk.id,
        filePath: chunk.filePath,
        sourceType: chunk.sourceType,
        symbolName: chunk.symbolName,
        startLine: chunk.startLine,
        endLine: chunk.endLine,
        tokenCount: effectiveCost,
        relevanceScore: scoresById.get(chunk.id) ?? 0,
        status: 'admitted',
        reason: chunk.isIntactBoundary
          ? `Admitted (${chunk.nodeKind})`
          : `Admitted (${chunk.boundaryNote})`,
        wasCited: false,
      });

      const headerPrefix =
        chunk.strategy === 'ast' && chunk.importsHeader
          ? `// Pinned AST imports context:\n${chunk.importsHeader}\n\n`
          : '';
      admitted.push({
        id: chunk.id,
        filePath: chunk.filePath,
        startLine: chunk.startLine,
        endLine: chunk.endLine,
        content: `${headerPrefix}${formatLinesWithNumbers(chunk.content, chunk.startLine)}`,
      });
    }

    return { admitted, rejected };
  };

  const scoresById = new Map<string, number>();
  const repoManifest = files
    .map((f) => `- ${f.path} [${f.sourceType}, ${f.lineCount} lines]`)
    .join('\n');

  const systemPrompt = `You are a precision software engineering codebase assistant.
You MUST answer using ONLY verified evidence from the repository via your tools.
Repository files:
${repoManifest}

Workflow:
1. Call search_chunks to locate relevant code, docs, error logs, and tests.
2. Call admit_chunks_to_context with the most relevant chunkIds to read exact line-numbered source code.
3. Optionally call find_symbol_references or inspect_file_lines to verify cross-file callers or exact line numbers.
4. Never guess line numbers or symbol names. Once you have sufficient evidence in your context window, stop calling tools and provide a clear summary.`;

  const contents: Content[] = [
    {
      role: 'user',
      parts: [{ text: query }],
    },
  ];

  const MAX_TOOL_TURNS = 4;
  for (let turn = 0; turn < MAX_TOOL_TURNS; turn += 1) {
    const stepStart = Date.now();
    const res: GenerateContentResponse = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents,
      config: {
        systemInstruction: systemPrompt,
        tools: [{ functionDeclarations: TOOL_DECLARATIONS }],
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      },
    });

    if (res.usageMetadata) {
      promptTokensActual += res.usageMetadata.promptTokenCount ?? 0;
      outputTokensActual += res.usageMetadata.candidatesTokenCount ?? 0;
    }

    const candidateContent = res.candidates?.[0]?.content;
    const functionCalls = res.functionCalls;

    if (!functionCalls || functionCalls.length === 0) {
      break;
    }

    if (candidateContent) {
      contents.push(candidateContent);
    }

    const responseParts: Content['parts'] = [];

    for (const fnCall of functionCalls) {
      const fnName = fnCall.name ?? 'unknown';
      const args = (fnCall.args ?? {}) as Record<string, unknown>;
      const callStart = Date.now();

      addTrace({
        phase: 'tool_call',
        title: `Invoke ${fnName}`,
        detail: JSON.stringify(args),
        toolName: fnName,
        toolArgs: args,
        durationMs: Date.now() - stepStart,
      });

      let resultPayload: Record<string, unknown> = {};

      if (fnName === 'search_chunks') {
        const q = String(args.query ?? query);
        const requestedTypes = Array.isArray(args.sourceTypes)
          ? (args.sourceTypes.map(String) as SourceType[])
          : null;
        const limit = Math.min(12, Math.max(1, Number(args.maxResults ?? 8)));
        const qTokens = tokenizeQuery(q);

        const ranked = chunks
          .filter((c) => (requestedTypes && requestedTypes.length > 0 ? requestedTypes.includes(c.sourceType) : true))
          .map((c) => {
            const score = scoreChunkRelevance(c, qTokens, budget.sourceWeights);
            scoresById.set(c.id, Math.max(scoresById.get(c.id) ?? 0, score));
            return { chunk: c, score };
          })
          .filter((item) => item.score > 0)
          .sort((a, b) => b.score - a.score)
          .slice(0, limit);

        // Record retrieved chunks in ledger if not yet seen
        for (const item of ranked) {
          if (!ledgerMap.has(item.chunk.id)) {
            ledgerMap.set(item.chunk.id, {
              chunkId: item.chunk.id,
              filePath: item.chunk.filePath,
              sourceType: item.chunk.sourceType,
              symbolName: item.chunk.symbolName,
              startLine: item.chunk.startLine,
              endLine: item.chunk.endLine,
              tokenCount: item.chunk.tokenCount,
              relevanceScore: item.score,
              status: enabledSet.has(item.chunk.sourceType) ? 'evicted_budget' : 'filtered_source',
              reason: enabledSet.has(item.chunk.sourceType)
                ? 'Ranked in search; awaiting admission'
                : `Source type "${item.chunk.sourceType}" disabled`,
              wasCited: false,
            });
          }
        }

        resultPayload = {
          matches: ranked.map(({ chunk, score }) => ({
            chunkId: chunk.id,
            filePath: chunk.filePath,
            sourceType: chunk.sourceType,
            nodeKind: chunk.nodeKind,
            symbolName: chunk.symbolName,
            startLine: chunk.startLine,
            endLine: chunk.endLine,
            tokenCount: chunk.tokenCount,
            relevanceScore: score,
            preview: chunk.content.split('\n').slice(0, 3).join(' ').slice(0, 140),
          })),
        };

        addTrace({
          phase: 'tool_result',
          title: `Found ${ranked.length} candidate chunks`,
          detail: ranked.map((r) => `${r.chunk.filePath}:${r.chunk.startLine}-${r.chunk.endLine}`).slice(0, 4).join(', '),
          toolName: fnName,
          chunkIds: ranked.map((r) => r.chunk.id),
          durationMs: Date.now() - callStart,
        });
      } else if (fnName === 'admit_chunks_to_context') {
        const ids = Array.isArray(args.chunkIds) ? args.chunkIds.map(String) : [];
        const beforeTokens = tokensUsedInContext;
        const { admitted, rejected } = admitChunkList(ids, scoresById);
        const delta = tokensUsedInContext - beforeTokens;

        resultPayload = {
          remainingTokenBudget: Math.max(0, budget.totalTokenBudget - tokensUsedInContext),
          admittedChunks: admitted,
          rejectedChunks: rejected,
        };

        addTrace({
          phase: 'budget_allocation',
          title: `Admitted ${admitted.length} chunks (${rejected.length} skipped/evicted)`,
          detail: `Used ${tokensUsedInContext}/${budget.totalTokenBudget} context tokens${rejected.length > 0 ? ` · Rejected: ${rejected.join('; ')}` : ''}`,
          toolName: fnName,
          tokensDelta: delta,
          chunkIds: admitted.map((a) => a.id),
          durationMs: Date.now() - callStart,
        });
      } else if (fnName === 'find_symbol_references') {
        const sym = String(args.symbolName ?? '').trim();
        const refs: Array<{ filePath: string; line: number; text: string }> = [];
        if (sym.length >= 2) {
          for (const f of files) {
            const lines = f.content.split('\n');
            lines.forEach((lineText, idx) => {
              if (lineText.includes(sym) && refs.length < 18) {
                refs.push({
                  filePath: f.path,
                  line: idx + 1,
                  text: lineText.trim().slice(0, 140),
                });
              }
            });
          }
        }
        resultPayload = { symbolName: sym, references: refs };
        addTrace({
          phase: 'tool_result',
          title: `Traced ${refs.length} references to "${sym}"`,
          detail: refs.slice(0, 3).map((r) => `${r.filePath}:${r.line}`).join(', ') || 'No matches',
          toolName: fnName,
          durationMs: Date.now() - callStart,
        });
      } else if (fnName === 'inspect_file_lines') {
        const filePath = String(args.filePath ?? '');
        const file = files.find((f) => f.path === filePath);
        if (!file) {
          resultPayload = { error: `File not found: ${filePath}` };
        } else {
          const s = Math.max(1, Number(args.startLine ?? 1));
          const e = Math.min(file.lineCount, Math.max(s, Number(args.endLine ?? s + 25)));
          const slice = file.content.split('\n').slice(s - 1, e).join('\n');
          const cost = estimateTokens(slice);
          if (tokensUsedInContext + cost <= budget.totalTokenBudget) {
            tokensUsedInContext += cost;
            resultPayload = {
              filePath: file.path,
              startLine: s,
              endLine: e,
              content: formatLinesWithNumbers(slice, s),
            };
          } else {
            tokensEvicted += cost;
            resultPayload = {
              error: `Inspecting ${filePath}:${s}-${e} (${cost}t) would exceed remaining context budget.`,
            };
          }
        }
        addTrace({
          phase: 'tool_result',
          title: `Inspected ${filePath}:${args.startLine}-${args.endLine}`,
          detail: resultPayload.error ? String(resultPayload.error) : 'Loaded verified line window',
          toolName: fnName,
          durationMs: Date.now() - callStart,
        });
      }

      responseParts.push({
        functionResponse: {
          id: fnCall.id,
          name: fnName,
          response: resultPayload,
        },
      });
    }

    contents.push({ role: 'user', parts: responseParts });
  }

  // Fallback admission if the model stopped early without admitting any chunk
  if (admittedChunks.size === 0) {
    const qTokens = tokenizeQuery(query);
    const fallbackRanked = chunks
      .filter((c) => enabledSet.has(c.sourceType))
      .map((c) => {
        const s = scoreChunkRelevance(c, qTokens, budget.sourceWeights);
        scoresById.set(c.id, s);
        return { c, s };
      })
      .sort((a, b) => b.s - a.s)
      .slice(0, 6);

    admitChunkList(
      fallbackRanked.map((r) => r.c.id),
      scoresById,
    );
    addTrace({
      phase: 'budget_allocation',
      title: 'Auto-admitted top ranked chunks',
      detail: `Admitted ${admittedChunks.size} chunks within ${budget.totalTokenBudget} token cap`,
      chunkIds: Array.from(admittedChunks.keys()),
      durationMs: 2,
    });
  }

  // Final structured synthesis strictly grounded in admitted chunks
  const synthesisStart = Date.now();
  const admittedContextText = Array.from(admittedChunks.values())
    .map((c) => {
      const importsBlock =
        c.strategy === 'ast' && c.importsHeader
          ? `Pinned Imports:\n${c.importsHeader}\n`
          : '';
      return `=== CHUNK ${c.id} | file=${c.filePath} | source=${c.sourceType} | symbol=${c.symbolName} | lines=${c.startLine}-${c.endLine} ===\n${importsBlock}${formatLinesWithNumbers(c.content, c.startLine)}`;
    })
    .join('\n\n');

  const synthesisRes = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: `User question: ${query}

Admitted Context Chunks (with exact 1-indexed line numbers):
${admittedContextText}

Produce a precise, concise engineering answer in JSON.
Rules:
- Cite exact [filePath:startLine-endLine] inline in answerMarkdown for every technical claim.
- Only cite files and line numbers that actually appear in the Admitted Context Chunks above.
- Populate the citations array with exact startLine, endLine, chunkId, claimExcerpt (the claim you are supporting), and quotedText (exact substring copied from those lines).`,
    config: {
      systemInstruction:
        'You are a strict citation-grounded codebase assistant. Never fabricate line numbers or quotes.',
      responseMimeType: 'application/json',
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          answerMarkdown: {
            type: Type.STRING,
            description: 'Clear markdown answer with inline [filePath:startLine-endLine] citations.',
          },
          citations: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                filePath: { type: Type.STRING },
                startLine: { type: Type.INTEGER },
                endLine: { type: Type.INTEGER },
                chunkId: { type: Type.STRING },
                claimExcerpt: { type: Type.STRING },
                quotedText: { type: Type.STRING },
              },
              required: ['filePath', 'startLine', 'endLine', 'claimExcerpt', 'quotedText'],
            },
          },
        },
        required: ['answerMarkdown', 'citations'],
      },
    },
  });

  if (synthesisRes.usageMetadata) {
    promptTokensActual += synthesisRes.usageMetadata.promptTokenCount ?? 0;
    outputTokensActual += synthesisRes.usageMetadata.candidatesTokenCount ?? 0;
  }

  let parsed: {
    answerMarkdown: string;
    citations: Array<{
      filePath: string;
      startLine: number;
      endLine: number;
      chunkId?: string;
      claimExcerpt: string;
      quotedText: string;
    }>;
  } = {
    answerMarkdown: 'Unable to parse structured response.',
    citations: [],
  };

  try {
    parsed = JSON.parse((synthesisRes.text ?? '{}').trim());
  } catch {
    parsed = {
      answerMarkdown: synthesisRes.text ?? 'No answer returned.',
      citations: [],
    };
  }

  addTrace({
    phase: 'synthesis',
    title: 'Synthesize grounded answer',
    detail: `Generated ${parsed.citations.length} structured citations from ${admittedChunks.size} admitted chunks`,
    durationMs: Date.now() - synthesisStart,
  });

  // Deterministic Server-Side Citation Verification
  const verifyStart = Date.now();
  const verifiedCitations: VerifiedCitation[] = [];

  parsed.citations.forEach((rawCit, idx) => {
    const file = files.find((f) => f.path === rawCit.filePath);
    if (!file) {
      verifiedCitations.push({
        id: `cit-${idx + 1}`,
        filePath: rawCit.filePath,
        startLine: rawCit.startLine,
        endLine: rawCit.endLine,
        chunkId: rawCit.chunkId,
        sourceType: 'code',
        claimExcerpt: rawCit.claimExcerpt,
        quotedSnippet: rawCit.quotedText,
        status: 'unsupported',
        verificationNote: `File "${rawCit.filePath}" does not exist in repository.`,
      });
      return;
    }

    const lines = file.content.split('\n');
    const s = Math.max(1, Math.min(file.lineCount, rawCit.startLine));
    const e = Math.max(s, Math.min(file.lineCount, rawCit.endLine));
    const slice = lines.slice(s - 1, e).join('\n');
    const quoteTokens = tokenizeQuery(rawCit.quotedText || rawCit.claimExcerpt);
    const sliceLower = slice.toLowerCase();

    const matchedTokens = quoteTokens.filter((t) => sliceLower.includes(t));
    const overlapRatio = quoteTokens.length > 0 ? matchedTokens.length / quoteTokens.length : 1;

    // Check if cited lines fall inside an admitted chunk
    const matchingAdmitted = Array.from(admittedChunks.values()).find(
      (c) => c.filePath === file.path && rangesOverlap(c.startLine, c.endLine, s, e),
    );

    let status: VerifiedCitation['status'] = 'verified';
    let note = 'Exact line range and quoted symbols verified on disk.';

    if (rawCit.startLine < 1 || rawCit.endLine > file.lineCount) {
      status = 'unsupported';
      note = `Line range ${rawCit.startLine}-${rawCit.endLine} out of bounds (1-${file.lineCount}).`;
    } else if (overlapRatio < 0.35 && quoteTokens.length >= 2) {
      // Check ±8 lines for line drift
      const wideStart = Math.max(1, s - 8);
      const wideEnd = Math.min(file.lineCount, e + 8);
      const wideSlice = lines.slice(wideStart - 1, wideEnd).join('\n').toLowerCase();
      const wideOverlap = quoteTokens.filter((t) => wideSlice.includes(t)).length / quoteTokens.length;
      if (wideOverlap >= 0.45) {
        status = 'line_drift';
        note = `Quoted code shifted within lines ${wideStart}-${wideEnd}; original span ${s}-${e} drifted.`;
      } else {
        status = 'unsupported';
        note = `Quoted symbols (${Math.round(overlapRatio * 100)}% match) not found at ${file.path}:${s}-${e}.`;
      }
    } else if (!matchingAdmitted) {
      status = 'line_drift';
      note = 'Line range exists on disk, outside the chunks explicitly admitted to context.';
    }

    if (status === 'verified' || status === 'line_drift') {
      // Mark matching ledger chunks as cited
      for (const entry of ledgerMap.values()) {
        if (entry.filePath === file.path && rangesOverlap(entry.startLine, entry.endLine, s, e)) {
          entry.wasCited = true;
        }
      }
    }

    verifiedCitations.push({
      id: `cit-${idx + 1}`,
      filePath: file.path,
      startLine: s,
      endLine: e,
      chunkId: matchingAdmitted?.id ?? rawCit.chunkId,
      sourceType: file.sourceType,
      claimExcerpt: rawCit.claimExcerpt,
      quotedSnippet: slice,
      status,
      verificationNote: note,
    });
  });

  const verifiedCount = verifiedCitations.filter((c) => c.status === 'verified').length;
  addTrace({
    phase: 'citation_verification',
    title: `Verified ${verifiedCount}/${verifiedCitations.length} citations`,
    detail: `${verifiedCount} exact grounded · ${verifiedCitations.filter((c) => c.status === 'line_drift').length} line drift · ${verifiedCitations.filter((c) => c.status === 'unsupported').length} unsupported`,
    durationMs: Date.now() - verifyStart,
  });

  const ledger = Array.from(ledgerMap.values()).sort((a, b) => {
    if (a.status === 'admitted' && b.status !== 'admitted') return -1;
    if (a.status !== 'admitted' && b.status === 'admitted') return 1;
    return b.relevanceScore - a.relevanceScore;
  });

  return {
    query,
    answerMarkdown: parsed.answerMarkdown,
    citations: verifiedCitations,
    trace,
    contextLedger: ledger,
    budgetSummary: {
      totalBudget: budget.totalTokenBudget,
      tokensUsedInContext,
      tokensEvicted,
      promptTokensActual,
      outputTokensActual,
      chunksRetrieved: ledger.length,
      chunksAdmitted: admittedChunks.size,
      chunksCited: ledger.filter((e) => e.wasCited).length,
    },
    durationMs: Date.now() - startedAt,
  };
}

export async function runEvaluationQuestion(params: {
  question: EvalQuestion;
  files: RepoFile[];
  chunks: CodeChunk[];
  budget: ContextBudgetConfig;
}): Promise<EvalQuestionResult> {
  const { question, files, chunks, budget } = params;
  const response = await runCodebaseAssistant({
    query: question.question,
    files,
    chunks,
    budget,
  });

  const admittedEntries = response.contextLedger.filter((e) => e.status === 'admitted');

  const targetBreakdown = question.expectedTargets.map((target) => {
    const retrieved = admittedEntries.some(
      (entry) =>
        entry.filePath === target.filePath &&
        rangesOverlap(entry.startLine, entry.endLine, target.startLine, target.endLine),
    );
    const cited = response.citations.some(
      (cit) =>
        cit.status === 'verified' &&
        cit.filePath === target.filePath &&
        rangesOverlap(cit.startLine, cit.endLine, target.startLine, target.endLine),
    );
    return { target, retrieved, cited };
  });

  const matchedTargets = targetBreakdown.filter((t) => t.retrieved).length;
  const totalTargets = question.expectedTargets.length;
  const retrievalRecall = totalTargets > 0 ? matchedTargets / totalTargets : 0;

  // Citation precision: fraction of returned citations that are verified against actual source lines
  // AND genuinely align with either an expected target or verified source evidence
  const totalCitationsCount = response.citations.length;
  const verifiedCitationsCount = response.citations.filter((c) => c.status === 'verified').length;
  const citationPrecision = totalCitationsCount > 0 ? verifiedCitationsCount / totalCitationsCount : 0;

  const f1Score =
    retrievalRecall + citationPrecision > 0
      ? (2 * retrievalRecall * citationPrecision) / (retrievalRecall + citationPrecision)
      : 0;

  return {
    questionId: question.id,
    question: question.question,
    category: question.category,
    strategy: budget.strategy,
    retrievalRecall: Number(retrievalRecall.toFixed(3)),
    citationPrecision: Number(citationPrecision.toFixed(3)),
    f1Score: Number(f1Score.toFixed(3)),
    matchedTargets,
    totalTargets,
    verifiedCitationsCount,
    totalCitationsCount,
    tokensUsed: response.budgetSummary.tokensUsedInContext,
    durationMs: response.durationMs,
    response,
    targetBreakdown,
  };
}
