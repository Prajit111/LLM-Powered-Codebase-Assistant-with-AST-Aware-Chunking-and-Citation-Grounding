import React, { useState } from 'react';
import {
  CheckCircle2,
  GitCompare,
  Loader2,
  Play,
  Target,
  XCircle,
} from 'lucide-react';
import type {
  AssistantResponse,
  ChunkingStrategy,
  EvalQuestion,
  EvalQuestionResult,
} from '../types.ts';

interface EvaluationViewProps {
  repoId: string;
  questions: EvalQuestion[];
  currentStrategy: ChunkingStrategy;
  resultsAst: EvalQuestionResult[];
  resultsFixed: EvalQuestionResult[];
  runningMode: 'idle' | 'ast' | 'fixed' | 'compare';
  onRunEval: (mode: 'ast' | 'fixed' | 'compare', questionId?: string) => Promise<void>;
  onInspectTrace: (response: AssistantResponse) => void;
  onJumpToLine: (filePath: string, startLine: number, endLine: number) => void;
}

function avg(nums: number[]): number {
  if (nums.length === 0) return 0;
  return nums.reduce((a, b) => a + b, 0) / nums.length;
}

export const EvaluationView: React.FC<EvaluationViewProps> = ({
  questions,
  currentStrategy,
  resultsAst,
  resultsFixed,
  runningMode,
  onRunEval,
  onInspectTrace,
  onJumpToLine,
}) => {
  const [selectedQuestionId, setSelectedQuestionId] = useState<string | null>(null);

  const activeResults = currentStrategy === 'ast' ? resultsAst : resultsFixed;
  const astRecall = avg(resultsAst.map((r) => r.retrievalRecall));
  const astPrecision = avg(resultsAst.map((r) => r.citationPrecision));
  const astF1 = avg(resultsAst.map((r) => r.f1Score));

  const fixedRecall = avg(resultsFixed.map((r) => r.retrievalRecall));
  const fixedPrecision = avg(resultsFixed.map((r) => r.citationPrecision));
  const fixedF1 = avg(resultsFixed.map((r) => r.f1Score));

  const displayRecall = currentStrategy === 'ast' ? astRecall : fixedRecall;
  const displayPrecision = currentStrategy === 'ast' ? astPrecision : fixedPrecision;
  const displayF1 = currentStrategy === 'ast' ? astF1 : fixedF1;

  const selectedAstResult = resultsAst.find((r) => r.questionId === selectedQuestionId);
  const selectedFixedResult = resultsFixed.find((r) => r.questionId === selectedQuestionId);
  const selectedQuestion = questions.find((q) => q.id === selectedQuestionId);

  return (
    <div className="h-full flex flex-col gap-4 min-h-0 overflow-auto pr-1">
      {/* Control Header & Aggregate Metrics */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4 shrink-0">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            Citation Precision &amp; Retrieval Recall Evaluation
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            {questions.length} ground-truth benchmark questions with verified file-and-line targets across code, logs, docs, and tests.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            disabled={runningMode !== 'idle' || questions.length === 0}
            onClick={() => onRunEval(currentStrategy)}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            {runningMode === 'ast' || runningMode === 'fixed' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Play className="w-3.5 h-3.5" />
            )}
            Run {currentStrategy === 'ast' ? 'AST-Aware' : 'Fixed-Size'} Suite
          </button>

          <button
            type="button"
            disabled={runningMode !== 'idle' || questions.length === 0}
            onClick={() => onRunEval('compare')}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-50 rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            {runningMode === 'compare' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <GitCompare className="w-3.5 h-3.5" />
            )}
            Compare AST vs. Fixed
          </button>
        </div>
      </div>

      {/* Aggregate Scorecards */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4 shrink-0">
        <div className="bg-white border border-slate-200 rounded-lg px-4 py-3">
          <div className="text-xs text-slate-500">
            Retrieval Recall ({currentStrategy.toUpperCase()})
          </div>
          <div className="mt-1 text-2xl font-semibold text-slate-900 tabular-nums">
            {activeResults.length > 0 ? `${Math.round(displayRecall * 100)}%` : '—'}
          </div>
          {resultsAst.length > 0 && resultsFixed.length > 0 && (
            <div className="mt-1 text-[11px] text-slate-500 tabular-nums">
              AST {Math.round(astRecall * 100)}% vs. Fixed {Math.round(fixedRecall * 100)}%
            </div>
          )}
        </div>

        <div className="bg-white border border-slate-200 rounded-lg px-4 py-3">
          <div className="text-xs text-slate-500">
            Citation Precision ({currentStrategy.toUpperCase()})
          </div>
          <div className="mt-1 text-2xl font-semibold text-slate-900 tabular-nums">
            {activeResults.length > 0 ? `${Math.round(displayPrecision * 100)}%` : '—'}
          </div>
          {resultsAst.length > 0 && resultsFixed.length > 0 && (
            <div className="mt-1 text-[11px] text-slate-500 tabular-nums">
              AST {Math.round(astPrecision * 100)}% vs. Fixed {Math.round(fixedPrecision * 100)}%
            </div>
          )}
        </div>

        <div className="bg-white border border-slate-200 rounded-lg px-4 py-3">
          <div className="text-xs text-slate-500">Combined F1 Grounding</div>
          <div className="mt-1 text-2xl font-semibold text-slate-900 tabular-nums">
            {activeResults.length > 0 ? `${Math.round(displayF1 * 100)}%` : '—'}
          </div>
          {resultsAst.length > 0 && resultsFixed.length > 0 && (
            <div className="mt-1 text-[11px] text-slate-500 tabular-nums">
              AST {Math.round(astF1 * 100)}% vs. Fixed {Math.round(fixedF1 * 100)}%
            </div>
          )}
        </div>

        <div className="bg-white border border-slate-200 rounded-lg px-4 py-3">
          <div className="text-xs text-slate-500">Evaluated Questions</div>
          <div className="mt-1 text-2xl font-semibold text-slate-900 tabular-nums">
            {activeResults.length} / {questions.length}
          </div>
          <div className="mt-1 text-[11px] text-slate-500">
            Click any row below to audit targets
          </div>
        </div>
      </div>

      {/* Benchmark Question Table + Detail Drawer */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 flex-1 min-h-0">
        <div className="xl:col-span-7 bg-white border border-slate-200 rounded-lg overflow-hidden flex flex-col min-h-[340px]">
          <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/80 flex items-center justify-between shrink-0">
            <h3 className="text-sm font-semibold text-slate-900">Benchmark Question Set</h3>
            <span className="text-xs text-slate-500 tabular-nums">{questions.length} cases</span>
          </div>

          <div className="flex-1 overflow-auto">
            <table className="w-full text-left border-collapse">
              <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500">
                <tr>
                  <th className="py-2.5 px-3">Question &amp; Category</th>
                  <th className="py-2.5 px-3 text-right">Targets</th>
                  <th className="py-2.5 px-3 text-right">Recall</th>
                  <th className="py-2.5 px-3 text-right">Precision</th>
                  <th className="py-2.5 px-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {questions.map((q) => {
                  const res = activeResults.find((r) => r.questionId === q.id);
                  const isSelected = selectedQuestionId === q.id;
                  return (
                    <tr
                      key={q.id}
                      onClick={() => setSelectedQuestionId(q.id)}
                      className={`transition-colors cursor-pointer ${
                        isSelected ? 'bg-blue-50/70' : 'hover:bg-slate-50'
                      }`}
                    >
                      <td className="py-3 px-3">
                        <div className="font-medium text-slate-900 line-clamp-2">{q.question}</div>
                        <div className="mt-1 text-[11px] text-slate-500 capitalize">
                          {q.category.replace(/_/g, ' ')} · {q.expectedTargets.length} citation targets
                        </div>
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-700">
                        {res ? `${res.matchedTargets}/${res.totalTargets}` : q.expectedTargets.length}
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums">
                        {res ? (
                          <span className={res.retrievalRecall >= 0.8 ? 'text-emerald-700 font-semibold' : 'text-amber-700 font-semibold'}>
                            {Math.round(res.retrievalRecall * 100)}%
                          </span>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums">
                        {res ? (
                          <span className={res.citationPrecision >= 0.8 ? 'text-emerald-700 font-semibold' : 'text-amber-700 font-semibold'}>
                            {Math.round(res.citationPrecision * 100)}%
                          </span>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                      <td className="py-3 px-3 text-right">
                        <button
                          type="button"
                          disabled={runningMode !== 'idle'}
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedQuestionId(q.id);
                            onRunEval(currentStrategy, q.id);
                          }}
                          className="px-2.5 py-1 text-[11px] font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
                        >
                          Run
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        {/* Target Breakdown & Audit Inspector */}
        <div className="xl:col-span-5 bg-white border border-slate-200 rounded-lg overflow-hidden flex flex-col min-h-[340px]">
          <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/80 flex items-center justify-between shrink-0">
            <div className="flex items-center gap-2">
              <Target className="w-4 h-4 text-slate-600" />
              <h3 className="text-sm font-semibold text-slate-900">Expected Citation Targets</h3>
            </div>
            {(selectedAstResult || selectedFixedResult) && (
              <button
                type="button"
                onClick={() => {
                  const targetRes = currentStrategy === 'ast' ? selectedAstResult : selectedFixedResult;
                  if (targetRes) onInspectTrace(targetRes.response);
                }}
                className="text-xs font-medium text-blue-600 hover:text-blue-800 cursor-pointer"
              >
                View Full Trace →
              </button>
            )}
          </div>

          <div className="flex-1 overflow-auto p-4 space-y-4">
            {!selectedQuestion ? (
              <div className="h-full flex flex-col items-center justify-center text-center py-8">
                <Target className="w-7 h-7 text-slate-300 mb-2" />
                <p className="text-xs text-slate-500">
                  Select a benchmark question on the left to inspect expected file-and-line targets and compare AST vs. Fixed results.
                </p>
              </div>
            ) : (
              <>
                <div className="text-xs font-medium text-slate-900 leading-relaxed">
                  {selectedQuestion.question}
                </div>

                <div className="space-y-2.5">
                  {selectedQuestion.expectedTargets.map((target, idx) => {
                    const activeResult = currentStrategy === 'ast' ? selectedAstResult : selectedFixedResult;
                    const breakdown = activeResult?.targetBreakdown[idx];
                    return (
                      <div
                        key={idx}
                        onClick={() => onJumpToLine(target.filePath, target.startLine, target.endLine)}
                        className="p-3 border border-slate-200 rounded-lg hover:border-slate-300 hover:bg-slate-50/60 transition-colors cursor-pointer"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-xs font-semibold text-blue-700 truncate tabular-nums">
                            {target.filePath}:{target.startLine}–{target.endLine}
                          </span>
                          <span className="text-[11px] capitalize text-slate-500 shrink-0">
                            {target.sourceType}
                          </span>
                        </div>
                        <p className="mt-1 text-xs text-slate-600">{target.description}</p>

                        {breakdown && (
                          <div className="mt-2 pt-2 border-t border-slate-100 flex items-center gap-4 text-[11px]">
                            <span
                              className={`inline-flex items-center gap-1 font-medium ${
                                breakdown.retrieved ? 'text-emerald-700' : 'text-red-700'
                              }`}
                            >
                              {breakdown.retrieved ? (
                                <CheckCircle2 className="w-3.5 h-3.5" />
                              ) : (
                                <XCircle className="w-3.5 h-3.5" />
                              )}
                              {breakdown.retrieved ? 'Retrieved in Context' : 'Missed Retrieval'}
                            </span>

                            <span
                              className={`inline-flex items-center gap-1 font-medium ${
                                breakdown.cited ? 'text-emerald-700' : 'text-amber-700'
                              }`}
                            >
                              {breakdown.cited ? (
                                <CheckCircle2 className="w-3.5 h-3.5" />
                              ) : (
                                <XCircle className="w-3.5 h-3.5" />
                              )}
                              {breakdown.cited ? 'Cited in Answer' : 'Not Cited'}
                            </span>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
